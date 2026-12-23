import type Database from 'better-sqlite3';

export function applyExpertHomesSchema(db: Database.Database) {
  // Keep a vacancy so reopening cannot re-adopt a discarded legacy candidate.
  db.exec(`
    CREATE TABLE IF NOT EXISTS expert_homes (
      owner_key TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      role_id TEXT NOT NULL,
      session_id TEXT UNIQUE,
      PRIMARY KEY(owner_key, workspace_key, role_id)
    );
    CREATE TRIGGER IF NOT EXISTS retire_expert_home
    AFTER UPDATE OF status, is_deleted ON sessions
    WHEN NEW.status = 'archived' OR NEW.is_deleted = 1
    BEGIN UPDATE expert_homes SET session_id = NULL WHERE session_id = NEW.id; END;
    CREATE TRIGGER IF NOT EXISTS remove_expert_home AFTER DELETE ON sessions
    BEGIN UPDATE expert_homes SET session_id = NULL WHERE session_id = OLD.id; END;
  `);
}
