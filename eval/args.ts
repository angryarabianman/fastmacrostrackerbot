// Command-line flags shared by the evals, with two guards against spending money by accident:
// an unknown flag is an error (a mistyped "--model" once silently ran the paid default list), and a model that is not
// ":free" runs only with --paid.

export const FREE_MODEL = "nvidia/nemotron-3.5-super-vl:free@off";

/** "--name value" flags; "--paid" takes no value. --model and --models are the same flag. */
export function evalArgs(allowed: string[]): Record<string, string | true> {
  const known = new Set([...allowed, "model", "models", "paid"]);
  const out: Record<string, string | true> = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const name = a.slice(2);
    if (!known.has(name)) fail(`Unknown flag --${name}. Allowed: ${[...known].map((k) => `--${k}`).join(", ")}`);
    if (name === "paid") out.paid = true;
    else out[name === "model" ? "models" : name] = argv[++i] ?? fail(`--${name} needs a value`);
  }
  return out;
}

/** Model specs from --models ("a,b" for several, "a+b" for a fallback chain); free unless --paid is given. */
export function modelSpecs(args: Record<string, string | true>): string[] {
  const specs = typeof args.models === "string" ? args.models.split(",").map((s) => s.trim()).filter(Boolean) : [FREE_MODEL];
  const paid = specs.flatMap((s) => s.split("+")).filter((m) => !m.split("@")[0].endsWith(":free"));
  if (paid.length && !args.paid) {
    fail(`These models cost money: ${paid.join(", ")}.\nAsk before a paid run, then add --paid.`);
  }
  return specs;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
