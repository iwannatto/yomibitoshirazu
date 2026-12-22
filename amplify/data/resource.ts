import { type ClientSchema, a, defineData } from "@aws-amplify/backend";

/*== STEP 1 ===============================================================
The section below creates a Todo database table with a "content" field. Try
adding a new "isDone" field as a boolean. The authorization rule below
specifies that any user authenticated via an API key can "create", "read",
"update", and "delete" any "Todo" records.
=========================================================================*/
const schema = a.schema({
  User: a
    .model({
      name: a.string(),
      roomId: a.id(),
      room: a.belongsTo("Room", "roomId"),
      characters: a.hasMany("Character", "userId"),
      // Unix time (seconds) after which DynamoDB deletes the record. Pushed
      // 30 days ahead whenever the user opens the app.
      expiresAt: a.timestamp(),
    })
    // Lets a room load its members without scanning every user.
    .secondaryIndexes((index) => [index("roomId")]),
  Room: a
    .model({
      name: a.string().required(),
      users: a.hasMany("User", "roomId"),
      locked: a.boolean().required(),
      // Player IDs in turn order. Set together with locked when the game starts.
      order: a.id().array().required(),
      senryus: a.hasMany("Senryu", "roomId"),
      characters: a.hasMany("Character", "roomId"),
      // Unix time (seconds) after which DynamoDB deletes the record: 30 days
      // after the room was created. Its senryus and characters copy it, so
      // an abandoned game disappears as a whole.
      expiresAt: a.timestamp(),
    }),
  // One senryu per player. In round r, the player at position p of
  // Room.order writes into the senryu whose seat is (p - r + n) % n.
  Senryu: a.
    model({
      roomId: a.id().required(),
      room: a.belongsTo("Room", "roomId"),
      seat: a.integer().required(),
      characters: a.hasMany("Character", "senryuId"),
      expiresAt: a.timestamp(), // the room's
    }),
  // Keyed by (senryuId, index) so that a second write to the same cell is
  // rejected by DynamoDB. roomId lets a client load and subscribe to every
  // character of a room at once.
  Character: a.
    model({
      senryuId: a.id().required(),
      senryu: a.belongsTo("Senryu", "senryuId"),
      index: a.integer().required(),
      roomId: a.id().required(),
      room: a.belongsTo("Room", "roomId"),
      character: a.string().required(),
      userId: a.id().required(),
      user: a.belongsTo("User", "userId"),
      expiresAt: a.timestamp(), // the room's
    })
    .identifier(["senryuId", "index"]),
}).authorization((allow) => [allow.publicApiKey()]);

export type Schema = ClientSchema<typeof schema>;

export const data = defineData({
  schema,
  authorizationModes: {
    defaultAuthorizationMode: "apiKey",
    // API Key is used for a.allow.public() rules
    apiKeyAuthorizationMode: {
      expiresInDays: 365,
    },
  },
});

/*== STEP 2 ===============================================================
Go to your frontend source code. From your client-side code, generate a
Data client to make CRUDL requests to your table. (THIS SNIPPET WILL ONLY
WORK IN THE FRONTEND CODE FILE.)

Using JavaScript or Next.js React Server Components, Middleware, Server
Actions or Pages Router? Review how to generate Data clients for those use
cases: https://docs.amplify.aws/gen2/build-a-backend/data/connect-to-API/
=========================================================================*/

/*
"use client"
import { generateClient } from "aws-amplify/data";
import type { Schema } from "@/amplify/data/resource";

const client = generateClient<Schema>() // use this Data client for CRUDL requests
*/

/*== STEP 3 ===============================================================
Fetch records from the database and use them in your frontend component.
(THIS SNIPPET WILL ONLY WORK IN THE FRONTEND CODE FILE.)
=========================================================================*/

/* For example, in a React component, you can use this snippet in your
  function's RETURN statement */
// const { data: todos } = await client.models.Todo.list()

// return <ul>{todos.map(todo => <li key={todo.id}>{todo.content}</li>)}</ul>
