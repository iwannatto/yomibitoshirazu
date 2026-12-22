// One-off cleanup of records left behind before rooms were deleted together
// with their games and before records had an expiry (expiresAt / TTL).
//
//   npx tsx scripts/cleanup.ts <amplify_outputs.json> [--apply]
//
// Without --apply it only reports what it would do.
//
// - Deletes senryus and characters whose room no longer exists.
// - Deletes users created before the app started reusing the stored user ID
//   (USER_REUSE_DEPLOYED_AT): no browser can come back to them. Users still
//   in an existing room are kept.
// - Gives every remaining record without expiresAt one: rooms and users 30
//   days from now, senryus and characters their room's.

import { readFileSync } from "node:fs";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import type { Schema } from "../amplify/data/resource";
import { expiresAtFromNow } from "../src/game";

// End of the Amplify deployment that included 0b1350e (job 15 on main).
const USER_REUSE_DEPLOYED_AT = "2026-12-22T09:55:47Z";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const [outputsPath] = args.filter((a) => !a.startsWith("--"));
if (!outputsPath) {
  console.error("usage: npx tsx scripts/cleanup.ts <amplify_outputs.json> [--apply]");
  process.exit(1);
}
Amplify.configure(JSON.parse(readFileSync(outputsPath, "utf8")));
const client = generateClient<Schema>();

const listAll = async <T>(
  page: (
    nextToken: string | null | undefined
  ) => Promise<{ data: T[]; nextToken?: string | null; errors?: unknown[] }>
): Promise<T[]> => {
  const items: T[] = [];
  let nextToken: string | null | undefined;
  do {
    const res = await page(nextToken);
    if (res.errors) throw new Error(JSON.stringify(res.errors));
    items.push(...res.data);
    nextToken = res.nextToken;
  } while (nextToken);
  return items;
};

// Runs the calls a few at a time and fails on the first error.
const runAll = async (
  label: string,
  calls: (() => Promise<{ errors?: unknown[] }>)[]
) => {
  for (let i = 0; i < calls.length; i += 20) {
    const results = await Promise.all(calls.slice(i, i + 20).map((f) => f()));
    const failed = results.find((r) => r.errors);
    if (failed) throw new Error(`${label}: ${JSON.stringify(failed.errors)}`);
  }
  console.log(`${label}: ${calls.length} done`);
};

const main = async () => {
  const opts = { limit: 1000 };
  const [rooms, senryus, characters, users] = await Promise.all([
    listAll((nextToken) => client.models.Room.list({ ...opts, nextToken })),
    listAll((nextToken) => client.models.Senryu.list({ ...opts, nextToken })),
    listAll((nextToken) => client.models.Character.list({ ...opts, nextToken })),
    listAll((nextToken) => client.models.User.list({ ...opts, nextToken })),
  ]);
  const roomById = new Map(rooms.map((r) => [r.id, r]));

  const orphanSenryus = senryus.filter((s) => !roomById.has(s.roomId));
  const orphanCharacters = characters.filter((c) => !roomById.has(c.roomId));
  const staleUsers = users.filter(
    (u) =>
      u.createdAt < USER_REUSE_DEPLOYED_AT &&
      !(u.roomId && roomById.has(u.roomId))
  );
  const staleUserIds = new Set(staleUsers.map((u) => u.id));

  const roomsToStamp = rooms.filter((r) => r.expiresAt == null);
  // A room's expiry as it will be after stamping.
  const stampedAt = expiresAtFromNow();
  const roomExpiry = (roomId: string) =>
    roomById.get(roomId)?.expiresAt ?? stampedAt;
  const senryusToStamp = senryus.filter(
    (s) => roomById.has(s.roomId) && s.expiresAt == null
  );
  const charactersToStamp = characters.filter(
    (c) => roomById.has(c.roomId) && c.expiresAt == null
  );
  const usersToStamp = users.filter(
    (u) => !staleUserIds.has(u.id) && u.expiresAt == null
  );

  console.log(
    `found: ${rooms.length} rooms, ${senryus.length} senryus, ` +
      `${characters.length} characters, ${users.length} users`
  );
  console.log("delete:");
  console.log(`  senryus without a room:    ${orphanSenryus.length}`);
  console.log(`  characters without a room: ${orphanCharacters.length}`);
  console.log(
    `  users created before ${USER_REUSE_DEPLOYED_AT} and not in a room: ${staleUsers.length}`
  );
  console.log("set expiresAt:");
  console.log(`  rooms:      ${roomsToStamp.length}`);
  console.log(`  senryus:    ${senryusToStamp.length}`);
  console.log(`  characters: ${charactersToStamp.length}`);
  console.log(`  users:      ${usersToStamp.length}`);

  if (!apply) {
    console.log("dry run: nothing changed (pass --apply to do it)");
    return;
  }

  await runAll(
    "delete characters",
    orphanCharacters.map(
      (c) => () =>
        client.models.Character.delete({ senryuId: c.senryuId, index: c.index })
    )
  );
  await runAll(
    "delete senryus",
    orphanSenryus.map((s) => () => client.models.Senryu.delete({ id: s.id }))
  );
  await runAll(
    "delete users",
    staleUsers.map((u) => () => client.models.User.delete({ id: u.id }))
  );
  await runAll(
    "stamp rooms",
    roomsToStamp.map(
      (r) => () =>
        client.models.Room.update({ id: r.id, expiresAt: stampedAt })
    )
  );
  await runAll(
    "stamp senryus",
    senryusToStamp.map(
      (s) => () =>
        client.models.Senryu.update({
          id: s.id,
          expiresAt: roomExpiry(s.roomId),
        })
    )
  );
  await runAll(
    "stamp characters",
    charactersToStamp.map(
      (c) => () =>
        client.models.Character.update({
          senryuId: c.senryuId,
          index: c.index,
          expiresAt: roomExpiry(c.roomId),
        })
    )
  );
  await runAll(
    "stamp users",
    usersToStamp.map(
      (u) => () =>
        client.models.User.update({ id: u.id, expiresAt: expiresAtFromNow() })
    )
  );
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
