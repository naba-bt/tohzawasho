// Runs once when the server starts. It logs which release is running, so the "Failed to find Server Action" and
// 409 lines in the logs can be grouped by release (audit F01, issue #98). NEXT_DEPLOYMENT_ID is the git SHA the
// deploy build was made from; it is unset when running locally.
export function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  console.log(`[release] started ${process.env.NEXT_DEPLOYMENT_ID ?? "local"}`);
}
