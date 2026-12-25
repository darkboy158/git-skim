import { test } from 'node:test'
import assert from 'node:assert/strict'
import { KNOWN } from './known.cases.ts'
import { gradeAll } from './support/grade.ts'

for (const format of ['sha1', 'sha256'] as const) {
  test(`every line of the ${KNOWN.length} known changes gets the right label (${format})`, async t => {
    const g = await gradeAll(KNOWN, format)
    for (const x of g) {
      assert.deepEqual(x.hidden, [], `${x.name}: a line that a person must see was called mechanical`)
      assert.deepEqual(x.careful, [], `${x.name}: sent to the reader without need`)
      assert.deepEqual(x.mixed, [], x.name)
    }
    assert.equal(g.find(x => x.name.startsWith('move js: many blocks'))!.blank, 0, 'blank lines between moved blocks are not work for a reader')
    t.diagnostic(`${g.reduce((n, x) => n + x.lines, 0)} changed lines`)
  })
}
