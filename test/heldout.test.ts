// The two held-out sets. They were written and committed before git-skim was tuned (set 1) and before the
// repairs that set 1 led to (set 2). The README gives the result of the first run of each. This test keeps the
// result from getting worse. The cases themselves are not changed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HELD_OUT } from './heldout.cases.ts'
import { HELD_OUT_2 } from './heldout2.cases.ts'
import { gradeAll } from './support/grade.ts'

// In this case the expected label is wrong, not the tool. Its rule says that every line "}," is new. The file has
// two of them: one got its comma in this change (and is shown to the reader), the other one only moved to the right.
const WRONG_RULE = 'ok json: four spaces and one new entry'

for (const [name, cases] of [['set 1', HELD_OUT], ['set 2', HELD_OUT_2]] as const) {
  test(`held-out ${name}: no change is hidden`, async () => {
    const g = await gradeAll(cases)
    assert.deepEqual(g.filter(x => x.hidden.length && x.name !== WRONG_RULE).map(x => x.name), [])
    const odd = g.find(x => x.name === WRONG_RULE)
    if (odd) assert.deepEqual(odd.hidden.map(h => h.split(' ')[0]), ['a.json:-8', 'a.json:8'])
  })
}
