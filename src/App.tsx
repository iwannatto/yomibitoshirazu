import React, { useEffect, useState } from "react";
import type { Schema } from "../amplify/data/resource";
import { generateClient } from "aws-amplify/data";
import { Button, Flex, Input, View } from "@aws-amplify/ui-react";
import {
  ROWS,
  SENRYU_LENGTH,
  START_GAME,
  currentRound,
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
}: {
  user: User | null;
  setUser: React.Dispatch<React.SetStateAction<User | null>>;
  room: Room | null;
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

  return (
    <View
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        width: "100%",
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
      <p style={{ margin: 0 }}>{`Room name: ${room?.name}`}</p>
    </View>
  );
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
        setRooms(rooms);
      },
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
    await client.models.Room.delete({ id: room.id });
    setRooms((await client.models.Room.list()).data);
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

// Places each character by its index into the 5/7/5 rows. Empty cells are
// shown as "・" so that a missing character is visible.
const SenryuView = ({ cells }: { cells: Cells | undefined }) => (
  <>
    {ROWS.map(([from, to]) => {
      const row = [];
      for (let i = from; i < to; i++) {
        row.push(cells?.get(i)?.character ?? "・");
      }
      return (
        <p key={from} style={{ margin: 0 }}>
          {row.join("")}
        </p>
      );
    })}
  </>
);

const Play = ({ user, room }: { user: User; room: Room }) => {
  const [senryus, setSenryus] = useState<Senryu[]>([]);
  const [senryusSynced, setSenryusSynced] = useState(false);
  const [characters, setCharacters] = useState<Character[]>([]);
  const [charactersSynced, setCharactersSynced] = useState(false);
  const [enteredCharacter, setEnteredCharacter] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // "senryuId:index" of the last successful write, to hide the input before
  // the subscription delivers the new character.
  const [lastSubmitted, setLastSubmitted] = useState<string | null>(null);

  useEffect(() => {
    // roomId never changes after creation, so a server-side filter on it
    // sees every relevant create.
    const filter = { roomId: { eq: room.id } };
    const subOfSenryu = client.models.Senryu.observeQuery({ filter }).subscribe(
      {
        next: ({ items, isSynced }) => {
          setSenryus(items);
          setSenryusSynced(isSynced);
        },
      }
    );
    const subOfCharacter = client.models.Character.observeQuery({
      filter,
    }).subscribe({
      next: ({ items, isSynced }) => {
        setCharacters(items);
        setCharactersSynced(isSynced);
      },
    });
    return () => {
      subOfSenryu.unsubscribe();
      subOfCharacter.unsubscribe();
    };
  }, [room.id]);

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

  if (!senryusSynced || !charactersSynced || n === 0 || senryus.length < n) {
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
            <SenryuView cells={cellsBySenryuId.get(senryu.id)} />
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
    const chars = [...enteredCharacter.trim()];
    if (chars.length !== 1) {
      setError("1文字だけ入力してください");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const { errors } = await client.models.Character.create({
        senryuId: senryu.id,
        index: round,
        roomId: room.id,
        character: chars[0],
        userId: user.id,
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
    const subOfUser = client.models.User.observeQuery().subscribe({
      next: ({ items: users }) => {
        users = users.filter((user) => user.roomId === room.id);
        setUsersInRoom(users);
      },
    });
    const subOfRoom = client.models.Room.observeQuery({
      filter: { id: { eq: room.id } },
    }).subscribe({
      next: ({ items: rooms }) => {
        setRoom(rooms[0]);
      },
    });
    return () => {
      subOfUser.unsubscribe();
      subOfRoom.unsubscribe();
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
        client.models.Senryu.create({ roomId: room.id, seat })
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

function App() {
  const [user, setUser] = useState<User | null>(null);
  const [room, setRoom] = useState<Room | null>(null);

  useEffect(() => {
    const createUser = async () => {
      const createdUserResponse = await client.models.User.create({
        name: null,
      });
      setUser(createdUserResponse.data);
    };
    createUser();
  }, []);

  return (
    <main>
      <Header user={user} setUser={setUser} room={room} />
      {user !== null && room === null && (
        <Rooms user={user} setUser={setUser} setRoom={setRoom} />
      )}
      {user !== null && room !== null && (
        <Game user={user} room={room} setRoom={setRoom} />
      )}
    </main>
  );
}

export default App;
