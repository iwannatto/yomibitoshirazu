import React, { useEffect, useState } from "react";
import type { Schema } from "../amplify/data/resource";
import { generateClient } from "aws-amplify/data";
import { Button, Flex, Input, View } from "@aws-amplify/ui-react";
import {
  ROWS,
  SENRYU_LENGTH,
  START_GAME,
  currentRound,
  expiresAtFromNow,
  isConditionalCheckFailed,
  seatFor,
} from "./game";

const client = generateClient<Schema>();

type User = Schema["User"]["type"];
type Room = Schema["Room"]["type"];
type Senryu = Schema["Senryu"]["type"];
type Character = Schema["Character"]["type"];

const Header = ({
  user,
  setUser,
  room,
  setRoom,
}: {
  user: User | null;
  setUser: React.Dispatch<React.SetStateAction<User | null>>;
  room: Room | null;
  setRoom: React.Dispatch<React.SetStateAction<Room | null>>;
}) => {
  const [enteredUserName, setEnteredUserName] = useState<string>("");

  const updateUserName = async () => {
    if (user == null) {
      console.error("user == null");
      return;
    }
    const { data: updatedUser } = await client.models.User.update({
      id: user.id,
      name: enteredUserName,
    });
    setUser(updatedUser);
  };

  // The user stays in their room across reloads, so leaving is explicit.
  const leaveRoom = async () => {
    if (user == null || room == null) {
      return;
    }
    if (
      room.locked &&
      !confirm("ゲーム中に抜けると、ほかの人のゲームが進まなくなります。抜けますか？")
    ) {
      return;
    }
    const { data: updatedUser } = await client.models.User.update({
      id: user.id,
      roomId: null,
    });
    setUser(updatedUser);
    setRoom(null);
  };

  return (
    <View
      style={{
        // sticky (not fixed) keeps the header's space in the layout, so it
        // stays on top while scrolling without covering the content.
        position: "sticky",
        top: 0,
        backgroundColor: "#ff9900",
        color: "white",
        padding: "1rem",
        textAlign: "center",
        zIndex: 1000, // 他の要素よりも上に表示する
      }}
    >
      <p style={{ margin: 0 }}>{`User ID: ${user?.id}`}</p>
      <p style={{ margin: 0 }}>{`User name: ${user?.name}`}</p>
      <Flex style={{ alignItems: "center" }}>
        <Input
          style={{ height: "2rem", marginRight: "1rem" }}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
            setEnteredUserName(e.target.value)
          }
        />
        <Button onClick={updateUserName}>ユーザー名のセット</Button>
      </Flex>
      <Flex style={{ alignItems: "center", justifyContent: "center" }}>
        <p style={{ margin: 0 }}>{`Room name: ${room?.name}`}</p>
        {room && <Button onClick={leaveRoom}>部屋を出る</Button>}
      </Flex>
    </View>
  );
};

// Deletes a room together with its game: characters, then senryus, then the
// room, after taking its members out of it. Rooms nobody deletes expire
// through DynamoDB TTL instead (see expiresAt in the schema).
const deleteRoomWithGame = async (room: Room) => {
  const collect = async <T,>(
    page: (
      nextToken: string | null | undefined
    ) => Promise<{ data: T[]; nextToken?: string | null }>
  ): Promise<T[]> => {
    const items: T[] = [];
    let nextToken: string | null | undefined;
    do {
      const res = await page(nextToken);
      items.push(...res.data);
      nextToken = res.nextToken;
    } while (nextToken);
    return items;
  };
  const [characters, senryus, members] = await Promise.all([
    collect((nextToken) => room.characters({ nextToken })),
    collect((nextToken) => room.senryus({ nextToken })),
    collect((nextToken) =>
      client.models.User.listUserByRoomId({ roomId: room.id }, { nextToken })
    ),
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
    members.map((u) => client.models.User.update({ id: u.id, roomId: null }))
  );
  await client.models.Room.delete({ id: room.id });
};

const Rooms = ({
  user,
  setUser,
  setRoom,
}: {
  user: User;
  setUser: React.Dispatch<React.SetStateAction<User | null>>;
  setRoom: React.Dispatch<React.SetStateAction<Room | null>>;
}) => {
  const [rooms, setRooms] = useState<Room[]>([]);
  const [enteredRoomName, setEnteredRoomName] = useState<string>("");

  useEffect(() => {
    const sub = client.models.Room.observeQuery().subscribe({
      next: ({ items: rooms }) => {
        // observeQuery hands over the same array, mutated, on every update
        // after the first. Copy it, or React sees no change and the list
        // never re-renders.
        setRooms([...rooms]);
      },
      error: (err) => console.error("Room list subscription failed", err),
    });
    return () => {
      sub.unsubscribe();
    };
  }, []);

  const enterRoom = async (room: Room) => {
    if (room.locked) {
      alert("この部屋はゲーム中です");
      return;
    }
    const { data: updatedUser } = await client.models.User.update({
      id: user.id,
      roomId: room.id,
    });
    setUser(updatedUser);
    setRoom(room);
  };

  const deleteRoom = async (room: Room) => {
    if (room.locked) {
      const forceDelete = confirm(
        "この部屋はゲーム中ですが、本当に削除しますか？"
      );
      if (!forceDelete) {
        return;
      }
    }
    try {
      await deleteRoomWithGame(room);
    } catch (err) {
      console.error("Deleting the room failed", err);
      alert("部屋の削除に失敗しました。もう一度試してください");
    }
  };

  const createRoom = async () => {
    if (enteredRoomName === "") {
      alert("部屋名を入力してください");
      return;
    }

    await client.models.Room.create({
      name: enteredRoomName,
      locked: false,
      order: [],
      expiresAt: expiresAtFromNow(),
    });
    setRooms((await client.models.Room.list()).data);
  };

  return (
    <View>
      <h2>Rooms</h2>
      <ul>
        {rooms.map((room) => (
          <li key={room.id}>
            <Button
              onClick={() => enterRoom(room)}
            >{`Enter room "${room.name}"`}</Button>
            <Button onClick={() => deleteRoom(room)}>x</Button>
          </li>
        ))}
      </ul>
      <Input
        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
          setEnteredRoomName(e.target.value)
        }
      />
      <Button onClick={createRoom}>部屋を作成</Button>
    </View>
  );
};

// index -> Character for one senryu
type Cells = Map<number, Character>;

// Alternating colors that show where one submission ends and the next
// begins, since a submission may be several characters long.
const ENTRY_COLORS = ["#d32f2f", "#1565c0"];

// Places each submission by its index into the 5/7/5 rows. Empty cells are
// shown as "・" so that a missing submission is visible. With colored, the
// submissions alternate between red and blue by index.
const SenryuView = ({
  cells,
  colored = false,
}: {
  cells: Cells | undefined;
  colored?: boolean;
}) => (
  <>
    {ROWS.map(([from, to]) => {
      const row = [];
      for (let i = from; i < to; i++) {
        row.push(
          <span
            key={i}
            style={
              colored ? { color: ENTRY_COLORS[i % ENTRY_COLORS.length] } : {}
            }
          >
            {cells?.get(i)?.character ?? "・"}
          </span>
        );
      }
      return (
        <p key={from} style={{ margin: 0 }}>
          {row}
        </p>
      );
    })}
  </>
);

const cellKey = (c: { senryuId: string; index: number }) =>
  `${c.senryuId}:${c.index}`;

// Calls reload now, every few seconds, and whenever the tab comes back to the
// foreground. Subscriptions deliver changes immediately; this catches up on
// any event they missed. Returns a function that stops it.
const RESYNC_INTERVAL_MS = 3000;
const startResync = (reload: () => void): (() => void) => {
  reload();
  const intervalId = setInterval(reload, RESYNC_INTERVAL_MS);
  const onVisibilityChange = () => {
    if (document.visibilityState === "visible") reload();
  };
  document.addEventListener("visibilitychange", onVisibilityChange);
  return () => {
    clearInterval(intervalId);
    document.removeEventListener("visibilitychange", onVisibilityChange);
  };
};

const Play = ({ user, room }: { user: User; room: Room }) => {
  // Senryus and characters are never changed once written, so whatever
  // arrives (from a subscription or a reload) is simply added.
  const [senryuMap, setSenryuMap] = useState<Map<string, Senryu>>(new Map());
  const [characterMap, setCharacterMap] = useState<Map<string, Character>>(
    new Map()
  );
  const [synced, setSynced] = useState(false);
  const [enteredCharacter, setEnteredCharacter] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // "senryuId:index" of the last successful write, to hide the input before
  // the new character arrives.
  const [lastSubmitted, setLastSubmitted] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const addSenryus = (items: Senryu[]) => {
      if (cancelled || items.length === 0) return;
      setSenryuMap((prev) => {
        if (items.every((x) => prev.has(x.id))) return prev;
        const next = new Map(prev);
        items.forEach((x) => next.set(x.id, x));
        return next;
      });
    };
    const addCharacters = (items: Character[]) => {
      if (cancelled || items.length === 0) return;
      setCharacterMap((prev) => {
        if (items.every((x) => prev.has(cellKey(x)))) return prev;
        const next = new Map(prev);
        items.forEach((x) => next.set(cellKey(x), x));
        return next;
      });
    };

    // Live updates. roomId never changes after creation, so a server-side
    // filter on it sees every relevant create.
    const filter = { roomId: { eq: room.id } };
    const subs = [
      client.models.Senryu.onCreate({ filter }).subscribe({
        next: (x) => x && addSenryus([x]),
        error: (err) => console.error("Senryu subscription failed", err),
      }),
      client.models.Character.onCreate({ filter }).subscribe({
        next: (x) => x && addCharacters([x]),
        error: (err) => console.error("Character subscription failed", err),
      }),
    ];

    // Reloads through the room's indexes, now and then periodically, in case
    // an event was missed (reconnection, a tab in the background, ...).
    const reload = async () => {
      try {
        const { data: latestRoom } = await client.models.Room.get({
          id: room.id,
        });
        if (latestRoom == null) return;
        let token: string | null | undefined;
        do {
          const res = await latestRoom.senryus({ nextToken: token });
          addSenryus(res.data);
          token = res.nextToken;
        } while (token && !cancelled);
        do {
          const res = await latestRoom.characters({ nextToken: token });
          addCharacters(res.data);
          token = res.nextToken;
        } while (token && !cancelled);
        if (!cancelled) setSynced(true);
      } catch (err) {
        console.error("Reloading the game failed", err);
      }
    };
    const stopResync = startResync(reload);
    return () => {
      cancelled = true;
      subs.forEach((sub) => sub.unsubscribe());
      stopResync();
    };
  }, [room.id]);

  const senryus = [...senryuMap.values()];
  const characters = [...characterMap.values()];
  const order = room.order.filter((id): id is string => id != null);
  const n = order.length;

  const cellsBySenryuId = new Map<string, Cells>();
  for (const character of characters) {
    let cells = cellsBySenryuId.get(character.senryuId);
    if (cells == undefined) {
      cells = new Map();
      cellsBySenryuId.set(character.senryuId, cells);
    }
    cells.set(character.index, character);
  }
  const senryuBySeat = new Map(senryus.map((senryu) => [senryu.seat, senryu]));

  if (!synced || n === 0 || senryus.length < n) {
    return <p>準備中...</p>;
  }

  const round = currentRound(
    senryus.map((senryu) => senryu.id),
    characters
  );

  if (round >= SENRYU_LENGTH) {
    const sorted = [...senryus].sort((a, b) => a.seat - b.seat);
    return (
      <>
        <p>Completed!</p>
        {sorted.map((senryu) => (
          <View key={senryu.id} style={{ marginBottom: "1rem" }}>
            <SenryuView cells={cellsBySenryuId.get(senryu.id)} colored />
          </View>
        ))}
      </>
    );
  }

  const position = order.indexOf(user.id);
  if (position === -1) {
    return <p>このゲームには参加していません</p>;
  }
  const seat = seatFor(position, round, n);
  const senryu = senryuBySeat.get(seat);
  if (senryu == undefined) {
    return <p>準備中...</p>;
  }
  const cells = cellsBySenryuId.get(senryu.id);
  const submitted =
    cells?.has(round) === true || lastSubmitted === `${senryu.id}:${round}`;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    // Any number of characters is allowed: breaking the 5/7/5 rhythm with a
    // long submission is part of the fun. Only blank input is refused.
    const text = enteredCharacter.trim();
    if (text === "") {
      setError("文字を入力してください");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const { errors } = await client.models.Character.create({
        senryuId: senryu.id,
        index: round,
        roomId: room.id,
        character: text,
        userId: user.id,
        expiresAt: room.expiresAt ?? expiresAtFromNow(),
      });
      if (errors) {
        console.error(errors);
        setError(
          isConditionalCheckFailed(errors)
            ? "このマスにはすでに文字が入っています"
            : "提出に失敗しました。もう一度試してください"
        );
        return;
      }
      setLastSubmitted(`${senryu.id}:${round}`);
      setEnteredCharacter("");
    } catch (err) {
      console.error(err);
      setError("提出に失敗しました。もう一度試してください");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <SenryuView cells={cells} />
      <p>{`${round + 1} / ${SENRYU_LENGTH} 文字目`}</p>
      {submitted ? (
        <p>Please wait...</p>
      ) : (
        <form onSubmit={submit}>
          <Flex style={{ alignItems: "center" }}>
            <Input
              value={enteredCharacter}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                setEnteredCharacter(e.target.value)
              }
            />
            <Button type="submit" isDisabled={submitting}>
              文字を提出
            </Button>
          </Flex>
        </form>
      )}
      {error && <p style={{ color: "red" }}>{error}</p>}
    </>
  );
};

function shuffleArray<T>(array: T[]): T[] {
  const shuffled = [...array]; // 元の配列を変更しないようコピーを作成
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1)); // ランダムなインデックスを選択
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]; // 要素を交換
  }
  return shuffled;
}

const Game = ({
  user,
  room,
  setRoom,
}: {
  user: User;
  room: Room;
  setRoom: React.Dispatch<React.SetStateAction<Room | null>>;
}) => {
  const [usersInRoom, setUsersInRoom] = useState<User[]>([]);

  useEffect(() => {
    // Members are loaded through the roomId index. Changes come from
    // unfiltered subscriptions and are sorted out here: a server-side filter
    // on roomId would not deliver the update in which a user's roomId changes
    // away from this room, so departures would go unnoticed.
    let cancelled = false;
    const members = new Map<string, User>();
    const publish = () => {
      if (!cancelled) {
        setUsersInRoom([...members.values()]);
      }
    };
    const onChange = (user: User | null) => {
      if (user == null) return;
      if (user.roomId === room.id) {
        members.set(user.id, user);
      } else {
        members.delete(user.id);
      }
      publish();
    };
    const logError = (what: string) => (err: unknown) =>
      console.error(`${what} subscription failed`, err);
    const subs = [
      client.models.User.onCreate().subscribe({
        next: onChange,
        error: logError("User"),
      }),
      client.models.User.onUpdate().subscribe({
        next: onChange,
        error: logError("User"),
      }),
      client.models.User.onDelete().subscribe({
        next: (user) => {
          if (user == null) return;
          members.delete(user.id);
          publish();
        },
        error: logError("User"),
      }),
      client.models.Room.onUpdate({ filter: { id: { eq: room.id } } }).subscribe(
        {
          next: (updated) => updated && !cancelled && setRoom(updated),
          error: logError("Room"),
        }
      ),
      client.models.Room.onDelete({ filter: { id: { eq: room.id } } }).subscribe(
        {
          next: () => !cancelled && setRoom(null),
          error: logError("Room"),
        }
      ),
    ];

    // Reloads the room and its members now and periodically, in case an
    // event was missed. The member list read here replaces the current one.
    const reload = async () => {
      try {
        const { data: latestRoom } = await client.models.Room.get({
          id: room.id,
        });
        if (cancelled) return;
        if (latestRoom == null) {
          // The room was deleted.
          setRoom(null);
          return;
        }
        setRoom(latestRoom);
        const fresh = new Map<string, User>();
        let nextToken: string | null | undefined;
        do {
          const res = await client.models.User.listUserByRoomId(
            { roomId: room.id },
            { nextToken }
          );
          res.data.forEach((user) => fresh.set(user.id, user));
          nextToken = res.nextToken;
        } while (nextToken && !cancelled);
        members.clear();
        fresh.forEach((user, id) => members.set(id, user));
        publish();
      } catch (err) {
        console.error("Reloading the room failed", err);
      }
    };
    const stopResync = startResync(reload);

    return () => {
      cancelled = true;
      subs.forEach((sub) => sub.unsubscribe());
      stopResync();
    };
  }, [room.id, setRoom]);

  const removeUser = async (user: User) => {
    if (room.locked) {
      return;
    }
    await client.models.User.update({
      id: user.id,
      roomId: null,
    });
  };

  const startGame = async () => {
    const order = shuffleArray(usersInRoom.map((user) => user.id));
    if (order.length === 0) {
      return;
    }
    // If two players press the button at the same time, only one of them
    // gets past this point, so the senryus are created once.
    try {
      await client.graphql({
        query: START_GAME,
        variables: {
          input: { id: room.id, locked: true, order },
          condition: { locked: { eq: false } },
        },
      });
    } catch (err) {
      console.error("Could not start the game (already started?)", err);
      return;
    }
    await Promise.all(
      order.map((_, seat) =>
        client.models.Senryu.create({
          roomId: room.id,
          seat,
          expiresAt: room.expiresAt ?? expiresAtFromNow(),
        })
      )
    );
  };

  return (
    <>
      <ul>
        {usersInRoom.map((user) => (
          <li key={user.id} onClick={() => removeUser(user)}>
            {user.name}
            {room.locked ? "" : ": クリックでプレイヤー削除"}
          </li>
        ))}
      </ul>
      {room.locked || <Button onClick={startGame}>ゲーム開始</Button>}
      {room.locked && <Play user={user} room={room} />}
    </>
  );
};

// The user ID is kept in localStorage so that a reload (or StrictMode's
// second effect run) reuses the same User instead of creating another one.
// Add ?player=2 (any value) to the URL to play as a separate user in another
// tab of the same browser.
const userIdKey = () => {
  const player = new URLSearchParams(location.search).get("player");
  return player ? `userId:${player}` : "userId";
};

let userPromise: Promise<User | null> | null = null;

const loadOrCreateUser = (): Promise<User | null> => {
  userPromise ??= (async () => {
    const storedId = localStorage.getItem(userIdKey());
    if (storedId) {
      const { data: storedUser } = await client.models.User.get({
        id: storedId,
      });
      if (storedUser) {
        // Push the expiry back: only users who stop coming expire.
        const { data: refreshedUser } = await client.models.User.update({
          id: storedUser.id,
          expiresAt: expiresAtFromNow(),
        });
        return refreshedUser ?? storedUser;
      }
    }
    const { data: createdUser } = await client.models.User.create({
      name: null,
      expiresAt: expiresAtFromNow(),
    });
    if (createdUser) {
      localStorage.setItem(userIdKey(), createdUser.id);
    }
    return createdUser;
  })();
  return userPromise;
};

function App() {
  const [user, setUser] = useState<User | null>(null);
  const [room, setRoom] = useState<Room | null>(null);

  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      const user = await loadOrCreateUser();
      if (cancelled || user == null) {
        return;
      }
      setUser(user);
      // Back to the room the user was in, e.g. after closing the tab.
      if (user.roomId) {
        const { data: room } = await client.models.Room.get({
          id: user.roomId,
        });
        if (!cancelled && room) {
          setRoom(room);
        }
      }
    };
    init();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <main>
      <Header user={user} setUser={setUser} room={room} setRoom={setRoom} />
      <div className="content">
        <div className="column">
          {user !== null && room === null && (
            <Rooms user={user} setUser={setUser} setRoom={setRoom} />
          )}
          {user !== null && room !== null && (
            <Game user={user} room={room} setRoom={setRoom} />
          )}
        </div>
      </div>
    </main>
  );
}

export default App;
