-- Add only missing names once, without changing history or device assignments.
SELECT pg_advisory_xact_lock('profile_revisions'::regclass::bigint);
WITH latest AS (
    SELECT profiles FROM profile_revisions ORDER BY revision DESC LIMIT 1
), seeded AS (
    SELECT profiles, jsonb_set(profiles, '{groups}', '{
        "base": ["git", "curl", "vim", "less", "man-db"],
        "server": ["openssh", "rsync", "tmux", "htop"],
        "desktop": ["firefox", "thunar", "alacritty", "noto-fonts"],
        "development": ["base-devel", "cmake", "python", "nodejs", "npm"],
        "devops": ["ansible", "podman", "kubectl", "jq"],
        "networking": ["iproute2", "bind", "traceroute", "mtr"],
        "media": ["mpv", "ffmpeg", "imagemagick", "audacity"],
        "gaming": ["lutris", "gamemode", "mangohud", "gamescope"]
    }'::jsonb || (profiles->'groups')) AS merged
    FROM latest
)
INSERT INTO profile_revisions (profiles)
SELECT merged FROM seeded WHERE profiles <> merged;
