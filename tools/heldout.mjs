// Prints the result on the two held-out sets, with every miss in both directions.
//   node tools/heldout.mjs [1|2]
import { gradeAll, print } from '../test/support/grade.ts'
import { HELD_OUT } from '../test/heldout.cases.ts'
import { HELD_OUT_2 } from '../test/heldout2.cases.ts'

for (const n of process.argv[2] ? [Number(process.argv[2])] : [1, 2]) {
  const g = await gradeAll(n === 1 ? HELD_OUT : HELD_OUT_2)
  console.log(`Held-out set ${n}`)
  print(g)
  const trap = g.filter(x => !x.name.startsWith('ok ')), fair = g.filter(x => x.name.startsWith('ok '))
  console.log(`${trap.length} changes with a trap: ${trap.filter(x => !x.hidden.length).length} with every line that matters shown to the reader`)
  console.log(`${fair.length} honest mechanical changes: ${fair.filter(x => !x.careful.length && !x.mixed.length && !x.hidden.length).length} skimmed exactly as expected`)
  if (n === 2) console.log('The two hidden lines reported in "ok json: four spaces and one new entry" are a fault of the case, see test/heldout.test.ts')
}
