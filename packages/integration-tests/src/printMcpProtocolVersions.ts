import { MCP_SUPPORTED_PROTOCOL_VERSIONS } from "@jackline/shared";

const versions: readonly string[] = MCP_SUPPORTED_PROTOCOL_VERSIONS;
if (versions.length === 0) {
  console.error("MCP_SUPPORTED_PROTOCOL_VERSIONS is empty");
  process.exit(1);
}

for (const version of versions) {
  console.log(version);
}
