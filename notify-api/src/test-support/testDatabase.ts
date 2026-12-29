/**
 * A DB-backed test writes and deletes rows, and notify-api has no test preload that forces a test database. A test
 * file calls this at load, before it builds a client: anything but a database whose name ends in `_test` stops the
 * file. The message never holds the URL (it carries the password).
 */
export function assertTestDatabase(url: string | undefined = process.env["DATABASE_URL"]): string {
  const name = url === undefined || url === "" ? "" : new URL(url).pathname.slice(1);
  if (url === undefined || !name.endsWith("_test")) {
    throw new Error(
      "This test needs a scratch database: set DATABASE_URL to one whose name ends in _test (e.g. notify_test).",
    );
  }
  return url;
}
