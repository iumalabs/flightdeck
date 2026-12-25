-- Roles are enforced from here on (issue #191). Until now every signed-in user could change
-- everything, so existing users become admins and nobody loses access on upgrade; an admin can then
-- demote others in Settings. Later users start as members, except the first one of a fresh
-- installation (worker/modules/identity/users.ts).
UPDATE users SET role = 'admin';
