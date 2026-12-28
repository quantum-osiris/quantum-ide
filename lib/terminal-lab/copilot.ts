import { jcsCanonicalize, jcsSha256Hex } from "../osiris/jcs.ts"
import { sha256Hex } from "../quantum/engine.ts"

export type LabFile = { path: string; content: string }
export type Action = { command: string } | { files: LabFile[] } | { advice: string } | { read: string }

const starters = {
  py: 'import unittest\n\n\ndef parity(bits: str) -> int:\n    return bits.count("1") % 2\n\n\nclass TestParity(unittest.TestCase):\n    def test_bell(self):\n        for bits in ("00", "11"):\n            self.assertEqual(parity(bits), 0)\n        self.assertEqual(parity("01"), 1)\n\n\nif __name__ == "__main__":\n    unittest.main()\n',
  ts: 'function parity(bits: string): number {\n  return bits.split("1").length % 2 === 0 ? 1 : 0\n}\nfor (const bits of ["00", "11"]) {\n  if (parity(bits) !== 0) throw Error(bits)\n}\n',
  qasm: 'OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[2] q;\nbit[2] c;\nh q[0];\ncx q[0], q[1];\nc = measure q;\n',
}

export function diagnose(text: string) {
  const line = text.split(/\r?\n/).reverse().find(l => /error|failed|not found|denied|no such|traceback|syntax|context_exhausted|context window filled/i.test(l))
  if (!line) return "No recognizable error in recent output. Run a test and inspect its exit code and stderr."
  const tip = /context_exhausted|context window filled/i.test(line) ? "In HORUS, check /context and use /compact. Then ask about one file at a time."
    : /ModuleNotFound|ImportError/i.test(line) ? "Check the selected venv and run python3 -m pip list before installing the missing dependency."
    : /not found|no such/i.test(line) ? "Check the spelling, working directory and PATH with pwd and ls -la."
    : /denied/i.test(line) ? "Check file ownership. Write under /workspace. System paths are read-only."
    : /TS\d{4}/.test(line) ? "Open the indicated line in Code, check its types and rerun tsc --noEmit."
    : /SyntaxError|parse|syntax/i.test(line) ? "Inspect the indicated line and the preceding delimiter. Recheck with the compiler."
    : "Inspect the first failing assertion and compare its inputs and expected result before editing the source."
  return line.slice(-600) + "\n" + tip
}

// Never interpolate terminal output, research records or arbitrary prose into a shell.
export function planTask(input: string, transcript: string, current: LabFile | null): Action {
  const task = input.trim()
  if (task.length <= 256) {
    const question = task.replace(/\s+/g, " ").replace(/^(?:(?:ok|okay|alright|hey|hi|hello|please|horus)\b[ ,.!?:-]+){0,3}/i, "")
    if (/^(?:what can (?:you|horus) do(?: for me)?|how can you help(?: me)?|what are your capabilities|who are you)(?:[, ]+horus)?[ .!?]*$/i.test(question)) {
      return { advice: "I can inspect files, draft code, run tests and explain errors. Try “write a Python test”, “test bell.py” or “debug”. Use /assist verify to check a Workbench circuit or Research to find papers. Type horus in Terminal for the full console." }
    }
    // Fixed text only. This still needs approval through the normal proposal flow.
    if (/^(?:(?:create|make|draw|generate|show|print|design) (?:me )?)?(?:(?:a|an|the) )?(?:enhanced )?(?:horus (?:ascii(?: art)? )?banner|(?:ascii(?: art)? )?banner for horus)[ .!?]*$/i.test(question)) {
      return { command: "horus run 'show HORUS banner'" }
    }
  }
  const run = task.match(/^\/run\s+([\s\S]+)$/)
  if (run) return { command: run[1] }
  const write = input.trimStart().match(/^\/write ([\w.-]+)\n([\s\S]+)$/)
  if (write) return { files: [{ path: write[1], content: write[2] }] }
  const read = task.match(/^(?:read|open) ([\w.-]+)$/i)
  if (read) return { read: read[1] }
  const rename = task.match(/^(?:refactor|rename) ([A-Za-z_]\w*) to ([A-Za-z_]\w*)$/i)
  if (rename) {
    if (!current) return { advice: "First read the file with read filename.py. Then use rename oldName to newName." }
    const content = current.content.replace(new RegExp("\\b" + rename[1] + "\\b", "g"), rename[2])
    return content === current.content ? { advice: "No matching identifier in " + current.path }
      : { files: [{ path: current.path, content }] }
  }
  if (/^(debug|diagnose|explain (?:the )?(?:last|error|output)|why did)/i.test(task)) return { advice: diagnose(transcript) }
  const version = task.match(/^(?:(?:check|show|get|what is) (?:the )?)?(python3?|npm|git|node|apt-cache|horus)(?:\s+(?:--)?version)\??$/i)
  if (version) return { command: version[1].toLowerCase().replace(/^python$/, "python3") + " --version" }
  if (/^(?:list files|show (?:my )?files|ls(?: -la)?)$/i.test(task)) return { command: "ls -la" }
  if (/^(?:pwd|where am i\??)$/i.test(task)) return { command: "pwd" }
  if (/^run (?:the )?(?:python )?tests?$/i.test(task)) return { command: "python3 -m unittest discover -v" }
  if (/^run (?:the )?(?:npm|node) tests?$/i.test(task)) return { command: "npm test" }
  const test = task.match(/^(?:test|run|compile|check) ([\w][\w.-]*\.(py|ts|qasm|dna))$/)
  if (test) return { command: ({ py: "python3 ", ts: "tsc --noEmit ", dna: "qal-qasm ", qasm: "qal-qasm " }[test[2]] + test[1]) }
  const starter = task.match(/^(?:create|write|draft|generate) (?:a )?(?:bell (?:state )?)?(python|typescript|openqasm|qasm)(?: 3(?:\.0)?)?(?: (?:bell|parity|circuit|test|example|starter|file))*$/i)
  if (starter) {
    const ext = starter[1].toLowerCase() === "python" ? "py" : starter[1].toLowerCase() === "typescript" ? "ts" : "qasm"
    return { files: [{ path: "bell." + ext, content: starters[ext] }] }
  }
  return { advice: "Try “check HORUS version”, “list files”, “write a Python test”, “read bell.py”, “rename parity to bit_parity”, “test bell.py” or “debug”. Use /run followed by an exact shell command, or /write filename followed by a newline and source. Research prepares papers from verified records." }
}

const meanings: Record<string, string> = {
  horus: "Project HORUS dispatches subcommands through its Python CLI. The terminal bridge captures its two output streams separately.",
  npm: "npm manages Node packages. Project scripts can execute code.",
  apt: "apt install downloads Ubuntu packages into the session prefix. No privileged installation scripts run.",
  "apt-cache": "Read the signed Ubuntu package indexes.",
  python3: "Start the Python interpreter in this sandbox.",
  "qal-qasm": "Run the Workbench compiler on DNA-Lang or OpenQASM 3 and report diagnostics without sending a job.",
  tsc: "Check TypeScript source with the TypeScript compiler.",
  ls: "List files in the workspace.", pwd: "Print the working directory.", git: "Inspect or change a Git repository.",
  cat: "Copy file contents to stdout.", grep: "Filter matching lines.", echo: "Print arguments.", printf: "Format arguments as text.",
}
const flags: Record<string, string> = {
  "--version": "print the installed version", "-la": "show hidden files and long details", "-l": "long format",
  "-a": "include hidden entries", "-m": "run a Python module", "--noEmit": "skip JavaScript output", "-v": "verbose for unittest",
  "-y": "accept package prompts", "--help": "show command help", "-n": "line numbers for grep",
}
export function teachBefore(command: string) {
  if (command.startsWith("Write ")) return "Review every file. Approval replaces the listed workspace files. HORUS returns the SHA-256 of each file."
  const detail = command.split(/\s*(?:\|\||&&|[;|])\s*/).slice(0, 8).map(part => {
    const [name, ...args] = part.trim().split(/\s+/)
    const options = args.filter(arg => /^-/.test(arg)).map(flag => flag + " → " + (flags[flag] || "check this option in the command help"))
    return [meanings[name] || "Run " + name + " in the workspace shell.", ...options].join(" ")
  })
  if (/(^|[^|])\|([^|]|$)/.test(command)) detail.push("The pipe sends stdout into the next stage’s stdin. pipefail propagates upstream failures.")
  if (command.includes("&&")) detail.push("&& runs the next stage only after success.")
  if (command.includes(">")) detail.push("Check redirections. > replaces a file and >> appends.")
  return "Before running\n" + detail.join("\n") + "\nTool stdin is closed. Watch stdout for results and stderr for diagnostics."
}
export function teachAfter(code: number, output: string) {
  const reason = code === 0 ? "The command reported success. Check its output against the expected result."
    : code === 124 ? "The time limit expired." : code === 130 ? "The command was interrupted."
    : code === 127 ? "The shell could not find a command." : code === 125 ? "The tool stopped before completion."
    : "The command failed. " + diagnose(output)
  return "Exit " + code + " · " + reason
}

export type Exit = { id: string; code: number; durationMs: number; stdoutSha256: string; stderrSha256: string; files?: Array<{path: string; sha256: string}> }
export function receipt(command: string, exit: Exit, stdout: string, stderr: string, files?: LabFile[]) {
  if (!/^[0-9a-f]{32}$/.test(exit.id) || !Number.isSafeInteger(exit.code) ||
      !Number.isSafeInteger(exit.durationMs) || exit.durationMs < 0 ||
      exit.stdoutSha256 !== sha256Hex(stdout) || exit.stderrSha256 !== sha256Hex(stderr)) throw Error("Output verification failed.")
  const artifacts = exit.files ?? []
  const expected = exit.code === 0 && files ? files : []
  if (!Array.isArray(artifacts) || artifacts.length !== expected.length ||
      artifacts.some((file, i) => Object.keys(file).length !== 2 ||
        file.path !== expected[i].path || file.sha256 !== sha256Hex(expected[i].content))) {
    throw Error("File verification failed.")
  }
  const record = {
    schema: "qal.terminal.run.v1", runtime: "vercel-firecracker", workspace: "/workspace", hardware: false,
    commandSha256: sha256Hex(command), id: exit.id, code: exit.code, durationMs: exit.durationMs,
    stdoutSha256: exit.stdoutSha256, stderrSha256: exit.stderrSha256, files: artifacts,
  }
  return jcsCanonicalize({ record, sha256: jcsSha256Hex(record) })
}
