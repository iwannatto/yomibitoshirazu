// Game rules shared by the UI and scripts/concurrency-test.ts.
//
// Nothing here is written to the database except Character records: the
// current round and each player's senryu are derived from the characters that
// exist, so concurrent submissions cannot overwrite each other's state.

export const SENRYU_LENGTH = 17;

// 5/7/5 rows as [from, to) index ranges.
export const ROWS: [number, number][] = [
  [0, 5],
  [5, 12],
  [12, 17],
];

type CharacterLike = { senryuId: string; index: number };

// senryuId -> set of filled indices
export const filledIndices = (
  characters: CharacterLike[]
): Map<string, Set<number>> => {
  const result = new Map<string, Set<number>>();
  for (const { senryuId, index } of characters) {
    let set = result.get(senryuId);
    if (set == undefined) {
      set = new Set();
      result.set(senryuId, set);
    }
    set.add(index);
  }
  return result;
};

export const firstEmptyIndex = (filled: Set<number> | undefined): number => {
  let i = 0;
  while (i < SENRYU_LENGTH && filled?.has(i)) {
    i++;
  }
  return i;
};

// The round is the first index that some senryu still lacks: every index
// below it is filled in every senryu. SENRYU_LENGTH means the game is over.
export const currentRound = (
  senryuIds: string[],
  characters: CharacterLike[]
): number => {
  const filled = filledIndices(characters);
  return Math.min(...senryuIds.map((id) => firstEmptyIndex(filled.get(id))));
};

// In round r, the player at position p of the order writes into the senryu
// whose seat is (p - r) mod n, so each senryu moves one player along per round.
export const seatFor = (position: number, round: number, n: number): number =>
  (((position - round) % n) + n) % n;

// The model client cannot attach a condition to an update, so the game start
// goes through raw GraphQL: the room is locked and the order set in one write,
// and only while the room is still unlocked.
//
// AppSync sends subscribers only the fields this mutation selects. Every
// field of Room must be selected, or other clients' Room subscriptions
// receive an incomplete update and never see the game start.
export const START_GAME = /* GraphQL */ `
  mutation StartGame(
    $input: UpdateRoomInput!
    $condition: ModelRoomConditionInput
  ) {
    updateRoom(input: $input, condition: $condition) {
      id
      name
      locked
      order
      expiresAt
      createdAt
      updatedAt
    }
  }
`;

// Records expire (DynamoDB TTL on expiresAt) this long after the room is
// created, or after the user last opened the app.
export const TTL_DAYS = 30;
export const expiresAtFromNow = (): number =>
  Math.floor(Date.now() / 1000) + TTL_DAYS * 24 * 60 * 60;

export const isConditionalCheckFailed = (errors: { errorType?: string }[]) =>
  errors.some((e) => e.errorType?.includes("ConditionalCheckFailed"));
