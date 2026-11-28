/**
 * Local stand-in for the True Markets Gateway, for developing the live flow
 * without real funds.
 *
 *   npm run mock            starts it on http://127.0.0.1:4010
 *   curl -X POST http://127.0.0.1:4011/deposit -d '{"address":"<gift address>","amount":"10"}'
 *
 * Point the app at it with TM_API_BASE=http://127.0.0.1:4010 and
 * TM_KEY_FILE=.data/mock-api-key.json (see .env.example).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { MockGateway } from "../tests/mock-gateway";

const mock = new MockGateway();

async function main() {
  const url = await mock.start(4010);
  mkdirSync(".data", { recursive: true });
  writeFileSync(".data/mock-api-key.json", JSON.stringify(mock.apiKeyFile));
  console.log(`mock Gateway on ${url} (API key written to .data/mock-api-key.json)`);

  createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    try {
      const { address, amount } = JSON.parse(Buffer.concat(chunks).toString() || "{}");
      const ok = mock.deposit(String(address), String(amount || "10"));
      res.writeHead(ok ? 200 : 404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok }));
    } catch (error) {
      res.writeHead(400).end(String(error));
    }
  }).listen(4011, "127.0.0.1", () => console.log("deposit control on http://127.0.0.1:4011/deposit"));
}

main();
