import Link from "next/link"
import routes from "@/lib/archive-routes.json"

export default function ArchiveIndex() {
  return (
    <main className="mx-auto max-w-3xl px-4 py-10">
      <h1 className="text-2xl font-bold">Archive</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Early demo pages, kept for history. Each one shows numbers generated in the browser (Math.random or fixed
        values). None of them is connected to a simulator, a QPU or the OSIRIS service, and nothing on them is a result.
      </p>
      <ul className="mt-6 grid gap-1 sm:grid-cols-2">
        {(routes as string[]).map((r) => (
          <li key={r}><Link href={`/archive/${r}`} className="font-mono text-sm underline">/{r}</Link></li>
        ))}
      </ul>
    </main>
  )
}
