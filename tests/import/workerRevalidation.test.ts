import { mkdtemp, rm, writeFile } from 'fs/promises'
import { join } from 'path'
import { tmpdir } from 'os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { assertWorkerParseTarget } from '../../src/main/services/import/parserProtocol'

let directory = ''

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'michat-worker-revalidation-'))
})

afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true })
})

describe('assertWorkerParseTarget (worker-side TOCTOU re-validation)', () => {
  it('accepts a valid, in-policy text file', async () => {
    const file = join(directory, 'notes.txt')
    await writeFile(file, 'plain local-first notes', 'utf8')

    await expect(assertWorkerParseTarget(file)).resolves.toBeUndefined()
  })

  it('rejects an unsupported extension that a stat-only check would allow', async () => {
    const file = join(directory, 'payload.exe')
    await writeFile(file, 'tiny', 'utf8')

    await expect(assertWorkerParseTarget(file)).rejects.toThrow(/Unsupported file type: exe/)
  })

  it('rejects a docx whose content lacks the ZIP magic header', async () => {
    const file = join(directory, 'fake.docx')
    await writeFile(file, 'not actually a docx', 'utf8')

    await expect(assertWorkerParseTarget(file)).rejects.toThrow(/does not match the \.docx/)
  })

  it('rejects a pdf whose content does not match its extension', async () => {
    const file = join(directory, 'fake.pdf')
    await writeFile(file, 'this is not a pdf', 'utf8')

    await expect(assertWorkerParseTarget(file)).rejects.toThrow(/does not match the \.pdf/)
  })
})
