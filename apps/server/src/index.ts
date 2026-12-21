import { createApp } from "./app.js";
import { startSimulator, stopSimulator } from "./core/simulator.js";
import { env } from "./lib/env.js";
import { prisma } from "./lib/prisma.js";

const app = createApp();
const server = app.listen(env.PORT, () => {
  console.log(`Twiggy Genie server listening on http://localhost:${env.PORT}`);
});

// Resume orders that were in flight when the server last stopped.
startSimulator()
  .then((n) => n > 0 && console.log(`Order simulator resumed ${n} active order(s)`))
  .catch((err) => console.error("Order simulator failed to start:", err));

async function shutdown() {
  stopSimulator();
  server.close();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
