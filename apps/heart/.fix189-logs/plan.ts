import { Db } from "../src/db/database";
const db = new Db(":memory:");
console.log(db.all("EXPLAIN QUERY PLAN SELECT MAX(m.at) AS at FROM sessions s JOIN messages m ON m.session_id = s.id WHERE s.project = ? AND s.card_id = ?", "a", "b"));
