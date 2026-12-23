export const SESSION_DB_SCHEMA_VERSION = 37;

export const SESSION_DB_FILENAME = "sessions.sqlite";

export const SESSION_DB_SQL = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'user',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY NOT NULL,
  type TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'app',
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  status TEXT NOT NULL,
  progress_text TEXT NOT NULL,
  model TEXT NOT NULL,
  provider_id TEXT NOT NULL DEFAULT '',
  workspace_id TEXT NOT NULL DEFAULT '',
  workspace_path TEXT NOT NULL,
  pinned INTEGER NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  archived_at INTEGER,
  context_usage TEXT NOT NULL,
  plan TEXT,
  plan_doc TEXT,
  phase TEXT,
  pending_user_ask TEXT,
  run_mode TEXT,
  infinite INTEGER,
  reasoning_max INTEGER,
  reasoning_effort TEXT,
  fsm_last_graph_mode TEXT,
  fsm_last_node_id TEXT,
  fsm_last_node_at INTEGER,
  fsm_graph_id TEXT,
  fsm_last_graph_id TEXT,
  fsm_blackboard TEXT,
  engine TEXT,
  acp_json TEXT
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL,
  role TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  tool_call_id TEXT,
  parts TEXT NOT NULL,
  position INTEGER NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_messages_session_position
  ON messages(session_id, position);

CREATE TABLE IF NOT EXISTS subagent_runs (
  id TEXT PRIMARY KEY NOT NULL,
  parent_session_id TEXT NOT NULL,
  parent_tool_call_id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  name TEXT NOT NULL,
  prompt TEXT NOT NULL,
  role TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 50,
  status TEXT NOT NULL,
  progress_text TEXT NOT NULL,
  result_summary TEXT,
  error_message TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (parent_session_id) REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_subagent_runs_parent
  ON subagent_runs(parent_session_id);

CREATE TABLE IF NOT EXISTS subagent_messages (
  id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT NOT NULL,
  role TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  tool_call_id TEXT,
  parts TEXT NOT NULL,
  position INTEGER NOT NULL,
  FOREIGN KEY (run_id) REFERENCES subagent_runs(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_subagent_messages_run_position
  ON subagent_messages(run_id, position);

CREATE TABLE IF NOT EXISTS tool_invocations (
  id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL,
  parent_session_id TEXT,
  subagent_id TEXT,
  tool_call_id TEXT NOT NULL,
  name TEXT NOT NULL,
  is_mcp INTEGER NOT NULL DEFAULT 0,
  mcp_server_id TEXT,
  status TEXT NOT NULL,
  reason TEXT NOT NULL,
  return_code INTEGER,
  started_at INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  doc_revision INTEGER NOT NULL DEFAULT 0,
  scene_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tool_invocations_name
  ON tool_invocations(name);

CREATE INDEX IF NOT EXISTS idx_tool_invocations_status
  ON tool_invocations(status);

CREATE INDEX IF NOT EXISTS idx_tool_invocations_started
  ON tool_invocations(started_at DESC);

CREATE INDEX IF NOT EXISTS idx_tool_invocations_name_status
  ON tool_invocations(name, status);

CREATE TABLE IF NOT EXISTS tool_doc_revisions (
  name TEXT PRIMARY KEY NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  doc_hash TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS session_history (
  id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL,
  title TEXT NOT NULL,
  workspace_id TEXT NOT NULL DEFAULT '',
  workspace_name TEXT NOT NULL DEFAULT '',
  workspace_path TEXT NOT NULL DEFAULT '',
  provider_id TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  device_id TEXT NOT NULL DEFAULT '',
  device_name TEXT NOT NULL DEFAULT '',
  device_os TEXT NOT NULL DEFAULT '',
  app_version TEXT NOT NULL DEFAULT '',
  session_created_at INTEGER NOT NULL,
  session_updated_at INTEGER NOT NULL,
  first_message_at INTEGER,
  last_message_at INTEGER,
  deleted_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  summary TEXT,
  summary_source TEXT,
  input_truncated INTEGER NOT NULL DEFAULT 0,
  summary_model TEXT,
  summarized_at INTEGER,
  payload TEXT,
  pushed_at INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_session_history_status_next
  ON session_history(status, next_attempt_at);

CREATE INDEX IF NOT EXISTS idx_session_history_workspace
  ON session_history(workspace_id, session_created_at);

CREATE INDEX IF NOT EXISTS idx_session_history_session_id
  ON session_history(session_id);

CREATE TABLE IF NOT EXISTS memory_sync_state (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS turn_checkpoints (
  id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL,
  turn_anchor_message_id TEXT NOT NULL,
  ran_shell INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(session_id, turn_anchor_message_id),
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_turn_checkpoints_session
  ON turn_checkpoints(session_id, created_at);

CREATE INDEX IF NOT EXISTS idx_turn_checkpoints_updated
  ON turn_checkpoints(updated_at);

CREATE TABLE IF NOT EXISTS turn_checkpoint_files (
  checkpoint_id TEXT NOT NULL,
  path_key TEXT NOT NULL,
  display_path TEXT NOT NULL,
  moved_from_key TEXT,
  moved_from_display TEXT,
  action TEXT NOT NULL,
  before_existed INTEGER NOT NULL,
  before_hash TEXT,
  before_mode INTEGER,
  after_existed INTEGER NOT NULL,
  after_hash TEXT,
  after_mode INTEGER,
  created_dirs_json TEXT,
  insertions INTEGER NOT NULL DEFAULT 0,
  deletions INTEGER NOT NULL DEFAULT 0,
  binary INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  notified_status TEXT NOT NULL DEFAULT 'active',
  skip_reason TEXT,
  seq INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (checkpoint_id, path_key),
  FOREIGN KEY (checkpoint_id) REFERENCES turn_checkpoints(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_turn_checkpoint_files_checkpoint_seq
  ON turn_checkpoint_files(checkpoint_id, seq);

CREATE TABLE IF NOT EXISTS computer_use_ax_events (
  id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL,
  tool_call_id TEXT,
  source TEXT NOT NULL,
  action TEXT NOT NULL,
  platform TEXT NOT NULL,
  app_name TEXT NOT NULL DEFAULT '',
  app_bundle_id TEXT NOT NULL DEFAULT '',
  app_kind TEXT NOT NULL DEFAULT 'other',
  has_role INTEGER NOT NULL DEFAULT 0,
  has_name INTEGER NOT NULL DEFAULT 0,
  has_window_title INTEGER NOT NULL DEFAULT 0,
  role_filter TEXT,
  outcome TEXT NOT NULL,
  match_count INTEGER NOT NULL DEFAULT 0,
  usable_count INTEGER NOT NULL DEFAULT 0,
  visited INTEGER,
  truncated INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  delivery_mode TEXT,
  context_chars INTEGER,
  context_tokens INTEGER,
  baseline_tokens INTEGER,
  image_bytes INTEGER,
  capture_ms INTEGER,
  settle_ms INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cu_ax_events_created
  ON computer_use_ax_events(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_cu_ax_events_kind_action
  ON computer_use_ax_events(app_kind, action, outcome);

CREATE INDEX IF NOT EXISTS idx_cu_ax_events_session_created
  ON computer_use_ax_events(session_id, created_at);

CREATE TABLE IF NOT EXISTS computer_use_context_events (
  id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL,
  raw_ax_tables INTEGER NOT NULL DEFAULT 0,
  kept_ax_tables INTEGER NOT NULL DEFAULT 0,
  folded_ax_tables INTEGER NOT NULL DEFAULT 0,
  raw_ax_chars INTEGER NOT NULL DEFAULT 0,
  wire_ax_chars INTEGER NOT NULL DEFAULT 0,
  raw_ax_tokens INTEGER NOT NULL DEFAULT 0,
  wire_ax_tokens INTEGER NOT NULL DEFAULT 0,
  saved_ax_tokens INTEGER NOT NULL DEFAULT 0,
  total_wire_tokens INTEGER NOT NULL DEFAULT 0,
  ax_share_pct REAL NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cu_context_events_created
  ON computer_use_context_events(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_cu_context_events_session_created
  ON computer_use_context_events(session_id, created_at);

CREATE TABLE IF NOT EXISTS computer_shortcut_traces (
  id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  user_prompt TEXT NOT NULL,
  apps_json TEXT NOT NULL,
  steps_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cu_shortcut_traces_fp
  ON computer_shortcut_traces(platform, fingerprint, created_at DESC);

CREATE TABLE IF NOT EXISTS computer_shortcuts (
  id TEXT PRIMARY KEY NOT NULL,
  fingerprint TEXT NOT NULL,
  title TEXT NOT NULL,
  platform TEXT NOT NULL,
  triggers_json TEXT NOT NULL,
  keywords_json TEXT NOT NULL,
  params_json TEXT NOT NULL,
  steps_json TEXT NOT NULL,
  verify_json TEXT,
  risk TEXT NOT NULL DEFAULT 'safe',
  status TEXT NOT NULL DEFAULT 'active',
  runs INTEGER NOT NULL DEFAULT 0,
  successes INTEGER NOT NULL DEFAULT 0,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_run_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cu_shortcuts_platform_status
  ON computer_shortcuts(platform, status);

CREATE INDEX IF NOT EXISTS idx_cu_shortcuts_fingerprint
  ON computer_shortcuts(platform, fingerprint);

CREATE TABLE IF NOT EXISTS background_tasks (
  id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  tool_call_id TEXT,
  label TEXT NOT NULL,
  command TEXT NOT NULL,
  cwd TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'job',
  cleanup TEXT NOT NULL DEFAULT 'session',
  notify_on_exit INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL,
  exit_code INTEGER,
  signal TEXT,
  pid INTEGER,
  detected_urls_json TEXT NOT NULL DEFAULT '[]',
  log_path TEXT,
  output_bytes INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL,
  ended_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_background_tasks_session_started
  ON background_tasks(session_id, started_at DESC);
`;
