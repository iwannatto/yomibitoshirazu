// Plays one whole game against a deployed backend with every player acting at
// the same time, and checks that no character is lost or duplicated.
//
//   npx tsx scripts/concurrency-test.ts [amplify_outputs.json] [players] [--keep]
//
// Run it against a sandbox (`npx ampx sandbox`), not production: it creates a
// room, users, senryus and characters, and deletes them at the end unless
// --keep is given.
//
// What it does:
// - Two clients press "start" at the same moment. Exactly one must succeed,
//   and a client subscribed to the room must receive the started room.
// - In every round, all players load the room's state, work out the round and
//   their senryu with the same functions as the UI, and submit at once. Each
//   player also sends a rival submit with a different character for the same
//   cell at the same moment, which the database must reject.
// - At the end, every senryu must hold exactly one character at each index
//   0..16, written by the player the rotation says.

import { readFileSync } from "node:fs";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import type { Schema } from "../amplify/data/resource";
import {
  SENRYU_LENGTH,
  START_GAME,
  currentRound,
  isConditionalCheckFailed,
  seatFor,
} from "../src/game";

const args = process.argv.slice(2);
const keep = args.includes("--keep");
const [outputsPath = "amplify_outputs.json", playersArg = "4"] = args.filter(
  (a) => !a.startsWith("--")
);
const n = Number(playersArg);

Amplify.configure(JSON.parse(readFileSync(outputsPath, "utf8")));
const client = generateClient<Schema>();

type Room = Schema["Room"]["type"];
type Senryu = Schema["Senryu"]["type"];
type Character = Schema["Character"]["type"];

const must = <T>(
  result: { data: T | null; errors?: unknown[] },
  what: string
): T => {
  if (result.errors || result.data == null) {
    throw new Error(`${what} failed: ${JSON.stringify(result.errors)}`);
  }
  return result.data;
};

const listSenryus = async (roomId: string): Promise<Senryu[]> => {
  const items: Senryu[] = [];
  let nextToken: string | null | undefined;
  do {
    const res = await client.models.Senryu.list({
      filter: { roomId: { eq: roomId } },
      limit: 1000,
      nextToken,
    });
    items.push(...must(res, "Senryu.list"));
    nextToken = res.nextToken;
  } while (nextToken);
  return items;
};

const listCharacters = async (roomId: string): Promise<Character[]> => {
  const items: Character[] = [];
  let nextToken: string | null | undefined;
  do {
    const res = await client.models.Character.list({
      filter: { roomId: { eq: roomId } },
      limit: 1000,
      nextToken,
    });
    items.push(...must(res, "Character.list"));
    nextToken = res.nextToken;
  } while (nextToken);
  return items;
};

const shuffle = <T>(array: T[]): T[] => {
  const a = [...array];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

const startGame = async (roomId: string, order: string[]) => {
  try {
    await client.graphql({
      query: START_GAME,
      variables: {
        input: { id: roomId, locked: true, order },
        condition: { locked: { eq: false } },
      },
    });
    return true;
  } catch (err) {
    const errors = (err as { errors?: { errorType?: string }[] }).errors ?? [];
    if (isConditionalCheckFailed(errors)) {
      return false;
    }
    throw err;
  }
};

// One player's turn, done the way the UI does it.
const playTurn = async (
  roomId: string,
  order: string[],
  userId: string
): Promise<{ ok: boolean; duplicateRejected: boolean }> => {
  const [senryus, characters] = await Promise.all([
    listSenryus(roomId),
    listCharacters(roomId),
  ]);
  const round = currentRound(
    senryus.map((s) => s.id),
    characters
  );
  const seat = seatFor(order.indexOf(userId), round, order.length);
  const senryu = senryus.find((s) => s.seat === seat);
  if (senryu == undefined) {
    throw new Error(`no senryu at seat ${seat}`);
  }
  const position = order.indexOf(userId);
  const input = {
    senryuId: senryu.id,
    index: round,
    roomId,
    character: String.fromCodePoint(0x3042 + position),
    userId,
  };
  // A second create for the same cell with different content, sent at the
  // same time: exactly one of the two may win. (Two byte-identical requests
  // that arrive together can both report success; they leave one identical
  // row, so that case is harmless and not what this checks.)
  const rival = { ...input, character: String.fromCodePoint(0x30a2 + position) };
  const results = await Promise.all([
    client.models.Character.create(input),
    client.models.Character.create(rival),
  ]);
  const succeeded = results.filter((r) => !r.errors).length;
  const rejected = results.filter(
    (r) => r.errors && isConditionalCheckFailed(r.errors)
  ).length;
  const other = results.filter(
    (r) => r.errors && !isConditionalCheckFailed(r.errors)
  );
  if (other.length > 0) {
    throw new Error(`unexpected error: ${JSON.stringify(other[0].errors)}`);
  }
  return { ok: succeeded === 1, duplicateRejected: rejected === 1 };
};

const main = async () => {
  const failures: string[] = [];
  const check = (condition: boolean, message: string) => {
    if (!condition) {
      failures.push(message);
      console.error(`NG: ${message}`);
    }
  };

  const room = must(
    await client.models.Room.create({
      name: `concurrency-test-${Date.now()}`,
      locked: false,
      order: [],
    }),
    "Room.create"
  );
  const users = await Promise.all(
    Array.from({ length: n }, async (_, i) =>
      must(
        await client.models.User.create({ name: `p${i}`, roomId: room.id }),
        "User.create"
      )
    )
  );
  const userIds = users.map((u) => u.id);
  console.log(`room ${room.id}, ${n} players`);

  try {
    // Another player's client watches the room, as the UI does, and must be
    // told that the game started.
    let resolveStarted: (room: Room) => void;
    const startSeen = new Promise<Room>((resolve) => {
      resolveStarted = resolve;
    });
    const subscriptionErrors: unknown[] = [];
    const watcher = client.models.Room.onUpdate({
      filter: { id: { eq: room.id } },
    }).subscribe({
      // An update whose payload lacks required fields arrives as null.
      next: (updated: Room | null) => {
        if (updated == null) {
          subscriptionErrors.push("received a null room");
        } else if (updated.locked) {
          resolveStarted(updated);
        }
      },
      error: (err) => subscriptionErrors.push(err),
    });
    // Give the subscription time to be established.
    await new Promise((resolve) => setTimeout(resolve, 2000));

    // Two players press "start" at once.
    const orders = [shuffle(userIds), shuffle(userIds)];
    const started = await Promise.all(
      orders.map((order) => startGame(room.id, order))
    );
    check(
      started.filter(Boolean).length === 1,
      `exactly one start must succeed, got ${started}`
    );
    const winner = started.indexOf(true);
    const seen = await Promise.race([
      startSeen,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 10000)),
    ]);
    watcher.unsubscribe();
    check(
      seen != null && seen.name === room.name && seen.order.length === n,
      `a watching client must receive the complete started room (errors: ${JSON.stringify(subscriptionErrors).slice(0, 300)})`
    );
    await Promise.all(
      userIds.map((_, seat) =>
        client.models.Senryu.create({ roomId: room.id, seat })
      )
    );
    const latestRoom = must(
      await client.models.Room.get({ id: room.id }),
      "Room.get"
    );
    const order = latestRoom.order.filter((id): id is string => id != null);
    check(
      JSON.stringify(order) === JSON.stringify(orders[winner]),
      "the stored order must be the winner's"
    );

    for (let r = 0; r < SENRYU_LENGTH; r++) {
      const results = await Promise.all(
        order.map((userId) => playTurn(room.id, order, userId))
      );
      check(
        results.every((x) => x.ok),
        `round ${r}: exactly one write per cell must succeed`
      );
      check(
        results.every((x) => x.duplicateRejected),
        `round ${r}: every rival write must be rejected`
      );
      process.stdout.write(`round ${r + 1}/${SENRYU_LENGTH} done\r`);
    }
    console.log();

    const [senryus, characters] = await Promise.all([
      listSenryus(room.id),
      listCharacters(room.id),
    ]);
    check(senryus.length === n, `expected ${n} senryus, got ${senryus.length}`);
    check(
      characters.length === n * SENRYU_LENGTH,
      `expected ${n * SENRYU_LENGTH} characters, got ${characters.length}`
    );
    for (const senryu of senryus) {
      const mine = characters.filter((c) => c.senryuId === senryu.id);
      for (let i = 0; i < SENRYU_LENGTH; i++) {
        const at = mine.filter((c) => c.index === i);
        check(
          at.length === 1,
          `seat ${senryu.seat} index ${i}: ${at.length} characters`
        );
        // Seat s at round i is held by the player at position (s + i) mod n.
        const expectedUser = order[(senryu.seat + i) % n];
        check(
          at[0]?.userId === expectedUser,
          `seat ${senryu.seat} index ${i}: written by the wrong player`
        );
      }
    }
    check(
      currentRound(
        senryus.map((s) => s.id),
        characters
      ) === SENRYU_LENGTH,
      "the game must be complete"
    );
  } finally {
    if (!keep) {
      const [senryus, characters] = await Promise.all([
        listSenryus(room.id),
        listCharacters(room.id),
      ]);
      await Promise.all(
        characters.map((c) =>
          client.models.Character.delete({ senryuId: c.senryuId, index: c.index })
        )
      );
      await Promise.all(
        senryus.map((s) => client.models.Senryu.delete({ id: s.id }))
      );
      await Promise.all(
        users.map((u) => client.models.User.delete({ id: u.id }))
      );
      await client.models.Room.delete({ id: room.id });
      console.log("cleaned up");
    }
  }

  if (failures.length > 0) {
    console.error(`FAILED: ${failures.length} problem(s)`);
    process.exit(1);
  }
  console.log("OK: no character lost or duplicated");
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
