import Database from "better-sqlite3";

const db = new Database("bandit.db");
const stmt = db.prepare("SELECT * FROM models_train WHERE id = ?");
const row = stmt.get("train-daemon");

console.log("Training daemon status:");
console.log(JSON.stringify({
  statusMessage: row.statusMessage,
  isTraining: row.isTraining,
  calledModels: row.calledModels,
  okStatus: row.okStatus,
  errorStatus: row.errorStatus,
  last_used_index: row.last_used_index
}, null, 2));

db.close();