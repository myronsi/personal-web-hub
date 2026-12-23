import { getContainerRuntimeClient } from 'testcontainers';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    dockerAvailable: boolean;
  }
}

export async function detectDocker(): Promise<
  { available: true } | { available: false; reason: string }
> {
  try {
    await getContainerRuntimeClient();
    return { available: true };
  } catch (error) {
    return { available: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

export default async function setup(project: TestProject): Promise<void> {
  const docker = await detectDocker();
  if (!docker.available) {
    const cause = `no Docker container runtime found (${docker.reason})`;
    if (process.env.CI) {
      throw new Error(
        `[test:integration] FAILED: ${cause}. In CI the Postgres integration tests must run.`,
      );
    }
    process.stderr.write(
      `\n[test:integration] SKIPPED: ${cause}. The Postgres integration tests did not run.\nStart Docker and run \`corepack pnpm test:integration\` again.\n\n`,
    );
  }
  project.provide('dockerAvailable', docker.available);
}
