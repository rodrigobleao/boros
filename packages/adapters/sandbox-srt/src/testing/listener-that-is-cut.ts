import { once } from "node:events";
import { listenForWordOnLoopback } from "../probe-listener.ts";
import { connectTo, sayInOneConnection, untilWordIsHeard } from "./connections.ts";

const [word = ""] = process.argv.slice(2);
const listener = await listenForWordOnLoopback(word);
const connection = await connectTo(listener.port);
connection.write(word);
await untilWordIsHeard(listener);
connection.resetAndDestroy();
await once(connection, "close");
await sayInOneConnection(listener, "another word");
listener.close();
process.stdout.write("It took another connection after the cut.");
