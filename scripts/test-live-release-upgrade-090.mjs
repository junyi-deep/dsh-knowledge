// Only the isolated main conversation and its reachable knowledge panel.
import { runSession } from './dsh-ui-test.mjs'
import { releaseUpgrade } from './fixtures/release-upgrade.mjs'

const { checks, options } = releaseUpgrade('0.9.0')
await runSession(checks, options)
