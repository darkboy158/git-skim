import { main } from './cli.ts'

process.stdout.on('error', (e: NodeJS.ErrnoException) => { if (e.code === 'EPIPE') process.exit(0); throw e }) // `git skim | head`
process.exitCode = await main(process.argv.slice(2)).catch((e: unknown) => {
  process.stderr.write(`git skim: unexpected fault, no label was given.\n${e instanceof Error ? e.stack : String(e)}\n`)
  return 2
})
