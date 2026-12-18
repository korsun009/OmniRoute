import { createHash } from "node:crypto";
import { getDbInstance } from "./core";
import type { Job } from "../providers/gatewayJobs";

// A poll may be repeated or made concurrently by several clients.
export function claimGatewayReceipt(job: Job) {
  const hash = createHash("sha256")
    .update(JSON.stringify([job.connection, job.key, job.id]))
    .digest("hex");
  const db = getDbInstance();
  db.prepare(
    "DELETE FROM key_value WHERE namespace='gatewayBilling' AND CAST(value AS INTEGER) < ?"
  ).run(Date.now());
  return (
    db
      .prepare("INSERT OR IGNORE INTO key_value(namespace,key,value) VALUES ('gatewayBilling',?,?)")
      .run(hash, String(job.expires)).changes === 1
  );
}
