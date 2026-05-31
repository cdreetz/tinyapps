import {
  CodeLanguage,
  Daytona,
  type ExecutionResult,
  type OutputMessage,
  type Sandbox,
} from "@daytona/sdk";
import type { InterpreterContext } from "@daytona/toolbox-api-client";

interface PythonSandboxRunOptions {
  code: string;
  envs?: Record<string, string>;
  timeout?: number;
  onStdout?: (text: string) => void;
  onStderr?: (text: string) => void;
}

export interface PythonSandbox {
  run(options: PythonSandboxRunOptions): Promise<ExecutionResult>;
  dispose(): Promise<void>;
}

export async function createDaytonaPythonSandbox(
  envVars: Record<string, string>,
): Promise<PythonSandbox> {
  const daytona = new Daytona();
  const sandbox = await daytona.create(
    {
      language: CodeLanguage.PYTHON,
      envVars,
      labels: { app: "multi-vim-rlm" },
      ephemeral: true,
      autoStopInterval: 5,
    },
    { timeout: 120 },
  );
  const context = await sandbox.codeInterpreter.createContext();

  return new DaytonaPythonSandbox(daytona, sandbox, context);
}

class DaytonaPythonSandbox implements PythonSandbox {
  constructor(
    private readonly daytona: Daytona,
    private readonly sandbox: Sandbox,
    private readonly context: InterpreterContext,
  ) {}

  async run({
    code,
    envs,
    timeout = 180,
    onStdout,
    onStderr,
  }: PythonSandboxRunOptions): Promise<ExecutionResult> {
    return this.sandbox.codeInterpreter.runCode(code, {
      context: this.context,
      envs,
      timeout,
      onStdout: (message: OutputMessage) => onStdout?.(message.output),
      onStderr: (message: OutputMessage) => onStderr?.(message.output),
    });
  }

  async dispose(): Promise<void> {
    await this.sandbox.codeInterpreter.deleteContext(this.context).catch(() => {});
    await this.daytona.delete(this.sandbox).catch(() => {});
    await this.daytona[Symbol.asyncDispose]?.().catch(() => {});
  }
}

export function buildSandboxEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  const keys = [
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "EXA_API_KEY",
    "RLM_MODEL",
  ];
  for (const key of keys) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  if (!env.RLM_MODEL) env.RLM_MODEL = "gpt-5.4";
  return env;
}
