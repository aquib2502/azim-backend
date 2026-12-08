/**
 * Creates an admin account: npm run admin:create -- <email>
 * The password is typed at a prompt, so it never reaches the shell history or the process list.
 */
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { z } from "zod";
import { Prisma } from "../src/generated/prisma/client.js";
import { prisma } from "../src/lib/prisma.js";
import { createUserSchema } from "../src/modules/users/schema.js";
import { createUser } from "../src/modules/users/service.js";

async function askPasswordTwice(): Promise<string> {
  // readline echoes what is typed to its output, so give it one that discards everything.
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  const terminal = Boolean(process.stdin.isTTY);
  const input = createInterface({ input: process.stdin, output: silent, terminal, historySize: 0 });
  const lines = input[Symbol.asyncIterator]();

  const ask = async (prompt: string) => {
    process.stdout.write(prompt);
    const line = await lines.next();
    process.stdout.write("\n");
    if (line.done) throw new Error("No password entered");
    return line.value;
  };

  try {
    const password = createUserSchema.shape.password.parse(await ask("Password (12 or more characters): "));
    if ((await ask("Repeat password: ")) !== password) throw new Error("The passwords do not match");
    return password;
  } finally {
    input.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 1) {
    throw new Error("Usage: npm run admin:create -- <email>\nThe password is asked for; do not pass it here.");
  }
  const email = createUserSchema.shape.email.parse(args[0]);
  const user = await createUser({ email, password: await askPasswordTwice() }, null);
  console.log(`Created admin account ${user.email}`);
}

try {
  await main();
} catch (error) {
  if (error instanceof z.ZodError) {
    console.error(error.issues.map((issue) => issue.message).join("\n"));
  } else if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    console.error("An account with this email already exists");
  } else {
    console.error(error instanceof Error ? error.message : error);
  }
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
