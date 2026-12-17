// Shape checks for user-supplied check targets and webhook URLs (issue #155). Rejecting a typo when
// the check is saved is the only point where the person who made it is still looking; otherwise it
// turns into a check that is permanently "down" for a reason unrelated to the target.

export function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

function isHostPort(value: string): boolean {
  const match = value.match(/^([^\s:/@]+):(\d{1,5})$/);
  if (!match) return false;
  const port = Number(match[2]);
  return port >= 1 && port <= 65535;
}

// Returns a message meant for the person filling in the form, or null when the target is usable.
export function describeInvalidTarget(type: string, target: string): string | null {
  if (type === "tcp") {
    return isHostPort(target) ? null : "A TCP target must look like host:port, e.g. 8.8.8.8:53.";
  }
  return isHttpUrl(target)
    ? null
    : "An HTTP target must be a full URL starting with http:// or https://.";
}
