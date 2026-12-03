/**
 * The engine config: the current project folder (see src/project/load.js),
 * compiled. Which project: AUTOAMB_PROJECT, else "project" in
 * autoamb.local.json, else projects/deadspace.
 *
 * Packs replace this file with their compiled config (see scripts/pack.js),
 * so a device never needs the project files or the schema validator.
 */
import { loadProject } from './project/load.js'

export default loadProject()
