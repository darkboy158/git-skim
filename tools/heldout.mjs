// Prints the result on the held-out set, with every miss in both directions.
import { gradeAll, print } from '../test/support/grade.ts'
import { HELD_OUT } from '../test/heldout.cases.ts'

const g = await gradeAll(HELD_OUT)
print(g)
const trap = g.filter(x => !x.name.startsWith('ok ')), fair = g.filter(x => x.name.startsWith('ok '))
console.log(`${trap.length} changes with a trap: ${trap.filter(x => !x.hidden.length).length} with every line that matters shown to the reader`)
console.log(`${fair.length} honest mechanical changes: ${fair.filter(x => !x.careful.length && !x.mixed.length && !x.hidden.length).length} skimmed exactly as expected`)
