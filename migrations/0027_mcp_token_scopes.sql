-- Split write access into separate scopes. Every token keeps exactly what it could do.
-- "write" stays for the previous server version, which reads it as access to everything.
ALTER TABLE mcp_tokens ADD COLUMN scopes text[] NOT NULL DEFAULT '{}';
UPDATE mcp_tokens SET scopes='{diagnose,sync,profiles,mode}' WHERE write;
