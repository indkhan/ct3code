import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Match listActiveProviderCloudThreads so a watcher only visits cloud threads still running.
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_provider_cloud_idx
    ON orchestration_v2_projection_threads(updated_at, thread_id)
    WHERE deleted_at IS NULL AND archived_at IS NULL
      AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.providerCloud.status') END)
        IN ('starting', 'running')
  `;

  // Earlier CT3 Code builds used migration id 145 for ProviderCloudThreadsIndex, so ensure
  // upstream's 145 index exists too on upgraded databases.
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_context_transfers_subagent_result_idx
    ON orchestration_v2_projection_context_transfers(source_thread_id, target_thread_id)
    WHERE type = 'subagent_result'
  `;
});
