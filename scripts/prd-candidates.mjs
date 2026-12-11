#!/usr/bin/env node
// Run from the project repository. Exit 0 with a JSON array, or 2 on error.
import { execFileSync } from 'node:child_process'
import { basename, isAbsolute, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'

const PRD_LINE = /^PRD:[ \t]*(.+)$/m
const PRD_PATH = /`([^`\r\n]+\.md)`|([^\s,`()]+\.md)(?=[\s,()]|$)/g
const MIGRATION = /^backend\/src\/main\/resources\/db\/migration\/(?:[^/]+\/)*(?:V[\d._]+|R)__[^/]+\.sql$/
const CONTROLLER = /^backend\/src\/main\/java\/.*Controller\.java$/
const JAVA_PACKAGE = /^backend\/src\/main\/java\/(.+)\/[^/]+\.java$/
const NON_SOURCE_DIR = /^(?:build|dist|target|out|coverage|node_modules|generated|generated-sources|test|tests|e2e|test-results|playwright-report|\.gradle)$/
const GRADLE_FILE = /(?:^|\/)build\.gradle(?:\.kts)?$/
const GRADLE_DEPENDENCY = /^\s*(?:api|implementation|compileOnly|runtimeOnly|annotationProcessor|(?:test|testFixtures)(?:Api|Implementation|CompileOnly|RuntimeOnly|AnnotationProcessor))\s*[( \t]\s*(?:platform\(\s*|enforcedPlatform\(\s*)?["']([^:'"\s]+:[^:'"\s]+)(?=[:'"])/gm
const NPM_DEPENDENCIES = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']

const SQL_STATEMENT = /\b(?:CREATE\s+(?:GLOBAL\s+TEMPORARY\s+)?TABLE\s+([\w$#]+)\s*\(([\s\S]*)\)|ALTER\s+TABLE\s+([\w$#]+)\s+ADD\s+([\s\S]+)|CREATE\s+(?:UNIQUE\s+|BITMAP\s+)?INDEX\s+([\w$#]+))/i
const SQL_TOKEN = /'(?:''|[^'])*'|[(),]|[^'(),]+/g
const COLUMN = /^\s*(?!(?:CONSTRAINT|PRIMARY|UNIQUE|CHECK|FOREIGN)\b)([\w$#]+)\s+\w/i
const JAVA_STRING = '"(?:\\\\.|[^"\\\\])*"'
const JAVA_COMMENT = new RegExp(JAVA_STRING + '|//[^\\n]*|/\\*[\\s\\S]*?\\*/', 'g')
const CLASS = /\bclass\s+\w+/
const JAVA_CONSTANT = /\bstatic\s+final\s+String\s+(\w+)\s*=\s*"([^"]*)"\s*;/g
const MAPPING = new RegExp('@((?:Request|Get|Post|Put|Delete|Patch)Mapping)\\b(?:\\s*\\(((?:' + JAVA_STRING + '|[^"()])*)\\))?', 'g')
const PATH_ATOM = JAVA_STRING + '|\\w+'
const PATH_VALUE = new RegExp('(?:^\\s*(?!\\w+\\s*=)|(?:^|,)\\s*(?:path|value)\\s*=\\s*)' +
  '(\\{\\s*(?:' + PATH_ATOM + ')(?:\\s*,\\s*(?:' + PATH_ATOM + '))*\\s*,?\\s*\\}|(?:' + PATH_ATOM + '))')
const PATH_ITEM = new RegExp(PATH_ATOM, 'g')
const PATH_VARIABLE = /\{[^/{}/:]+(?=:|\})/g

function run(command, args, cwd) {
  return execFileSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 64e6, stdio: 'pipe' })
}

function issuePrds(issue, cwd) {
  const body = run('gh', ['issue', 'view', issue, '--json', 'body', '--jq', '.body'], cwd)
  const line = body.match(PRD_LINE)?.[1] ?? ''
  const paths = Array.from(line.matchAll(PRD_PATH), ([, quoted, plain]) => quoted ?? plain)
  if (!paths.length) throw new Error('이슈에 PRD: 문서 경로가 없다. --prd <경로>로 지정한다.')
  return paths
}

// Split column definitions at their own level, keeping types and defaults intact.
function sqlColumns(definitions) {
  const columns = []
  let depth = 0
  let definition = ''
  for (const [token] of definitions.matchAll(SQL_TOKEN)) {
    if (token === ',' && depth === 0) {
      columns.push(definition)
      definition = ''
      continue
    }
    if (token === '(') depth++
    if (token === ')') depth--
    definition += token
  }
  columns.push(definition)
  return columns.map((column) => column.match(COLUMN)?.[1]).filter(Boolean)
}

function migrationObjects(sql) {
  const tables = []
  const columns = []
  const indexes = []
  const statements = sql.replace(/\/\*[\s\S]*?\*\/|--[^\n]*/g, '').split(';')
  for (const statement of statements) {
    const match = statement.match(SQL_STATEMENT)
    if (!match) continue
    const [, table, definitions, altered, added, index] = match
    if (table) tables.push(table)
    if (index) indexes.push(index)
    if (table || altered) {
      const fields = definitions ?? added.trim().replace(/^\(([\s\S]*)\)$/, '$1')
      columns.push(...sqlColumns(fields).map((column) => (table ?? altered) + '.' + column))
    }
  }
  return { tables, columns, indexes }
}

function normalizeRoute(route) {
  return route.replace(PATH_VARIABLE, '{_')
}

function joinRoute(prefix, path) {
  const left = prefix.startsWith('/') ? prefix : '/' + prefix
  return path ? left.replace(/\/$/, '') + '/' + path.replace(/^\//, '') : left
}

function mappingPaths(args, constants) {
  const value = args?.match(PATH_VALUE)?.[1]
  if (!value) return ['']
  return Array.from(value.matchAll(PATH_ITEM), ([item]) =>
    item.startsWith('"') ? item.slice(1, -1) : constants.get(item)).filter((path) => path !== undefined)
}

function controllerRoutes(java) {
  const source = java.replace(JAVA_COMMENT, (token) => token.startsWith('"') ? token : ' ')
  const classIndex = source.search(CLASS)
  const constants = new Map(Array.from(source.matchAll(JAVA_CONSTANT), ([, key, value]) => [key, value]))
  let prefixes = ['']
  const routes = []
  for (const { 1: annotation, 2: args, index } of source.matchAll(MAPPING)) {
    const paths = mappingPaths(args, constants)
    if (annotation === 'RequestMapping' && index < classIndex) {
      prefixes = paths
      continue
    }
    for (const prefix of prefixes) {
      routes.push(...paths.map((path) => joinRoute(prefix, path)))
    }
  }
  return routes
}

function dependencies(file, contents) {
  if (GRADLE_FILE.test(file)) {
    const source = contents.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/[^\n]*/gm, '')
    return Array.from(source.matchAll(GRADLE_DEPENDENCY), ([, name]) => name)
  }
  const pkg = JSON.parse(contents)
  return NPM_DEPENDENCIES.flatMap((key) => Object.keys(pkg[key] ?? {}))
}

function directories(files) {
  const packages = new Set()
  const roots = new Set()
  for (const file of files) {
    const parts = file.split('/')
    if (parts.some((part) => NON_SOURCE_DIR.test(part))) continue
    if (parts.length > 1) roots.add(parts[0])
    const match = file.match(JAVA_PACKAGE)
    if (match) packages.add(match[1].replaceAll('/', '.'))
  }
  return { package: packages, directory: roots }
}

function quoted(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function nameMentioned(doc, name, flags) {
  return new RegExp('(?<![\\w@/-]|[\\w]\\.)' + quoted(name) + '(?![\\w/-]|\\.[\\w])', flags).test(doc)
}

function inPrd(candidate, doc) {
  const { kind, name } = candidate
  if (kind === 'route') {
    const path = quoted(normalizeRoute(name))
    return new RegExp('(?<![\\w./%-])' + path + '(?![\\w/{}%~-]|\\.[\\w])').test(normalizeRoute(doc))
  }
  if (kind === 'migration') {
    const { tables, columns, indexes } = candidate
    const objects = [...tables, ...columns.map((column) => column.split('.').at(-1)), ...indexes]
    return nameMentioned(doc, name, 'i') || (objects.length > 0 && objects.every((object) => {
      return new RegExp('(?<![\\w$#])' + quoted(object) + '(?![\\w$#])', 'i').test(doc)
    }))
  }
  if (kind === 'directory') {
    return new RegExp('(?<![\\w./-])' + quoted(name) + '(?![\\w.-])').test(doc)
  }
  return nameMentioned(doc, name) || (kind === 'dependency' && name.includes(':') &&
    nameMentioned(doc, name.split(':').at(-1)))
}

function compare(git, base, head) {
  const filesAt = (ref) => git('ls-tree', '-rz', '--name-only', ref).split('\0').filter(Boolean)
  const diff = git('diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-status', '-z',
    base, head, '--').split('\0')
  const candidates = []
  const oldRoutes = new Set()
  const newRoutes = new Map()
  for (let i = 0; i < diff.length - 1; i += 2) {
    const [status, file] = diff.slice(i, i + 2)
    if (status === 'A' && MIGRATION.test(file)) {
      const objects = migrationObjects(git('show', head + ':' + file))
      candidates.push({ kind: 'migration', name: basename(file), file, ...objects })
    }
    if (CONTROLLER.test(file)) {
      if (status !== 'A') {
        for (const route of controllerRoutes(git('show', base + ':' + file))) {
          oldRoutes.add(normalizeRoute(route))
        }
      }
      if (status !== 'D') {
        for (const name of controllerRoutes(git('show', head + ':' + file))) {
          const key = normalizeRoute(name)
          if (!newRoutes.has(key)) newRoutes.set(key, { kind: 'route', name, file })
        }
      }
    }
    if (status !== 'D' && !file.split('/').some((part) => NON_SOURCE_DIR.test(part)) &&
        (GRADLE_FILE.test(file) || basename(file) === 'package.json')) {
      const old = status === 'A' ? [] : dependencies(file, git('show', base + ':' + file))
      const next = new Set(dependencies(file, git('show', head + ':' + file)))
      for (const name of next) {
        if (!old.includes(name)) candidates.push({ kind: 'dependency', name, file })
      }
    }
  }
  for (const [route, candidate] of newRoutes) {
    if (!oldRoutes.has(route)) candidates.push(candidate)
  }
  const before = directories(filesAt(base))
  for (const [kind, names] of Object.entries(directories(filesAt(head)))) {
    for (const name of names) {
      if (!before[kind].has(name)) candidates.push({ kind, name })
    }
  }
  return candidates
}

try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { prd: { type: 'string', multiple: true } },
  })
  const [issue, baseRef, headRef = 'HEAD'] = positionals
  if (!/^[1-9]\d*$/.test(issue ?? '') || !baseRef || positionals.length > 3) {
    throw new Error('사용법: prd-candidates.mjs <이슈 번호> <base> [head] [--prd <경로> ...]')
  }
  const root = run('git', ['rev-parse', '--show-toplevel']).trim()
  const git = (...args) => run('git', args, root)
  const commit = (ref) => git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim()
  const head = commit(headRef)
  const base = git('merge-base', commit(baseRef), head).trim()
  let prds = values.prd
  if (!prds) {
    try {
      prds = issuePrds(issue, root)
    } catch (error) {
      throw new Error('이슈 #' + issue + '의 PRD 경로를 읽을 수 없다. --prd <경로>로 지정한다.\n' + error.message)
    }
  }
  const docs = prds.map((prd) => {
    const path = relative(root, resolve(root, prd))
    if (!path || isAbsolute(path) || path === '..' || path.startsWith('..' + sep)) {
      throw new Error('저장소 안의 PRD 경로가 필요하다: ' + prd)
    }
    return git('cat-file', 'blob', head + ':' + path.split(sep).join('/'))
  })
  const candidates = compare(git, base, head)
  console.log(JSON.stringify(candidates.map((candidate) => ({
    ...candidate,
    inPrd: docs.some((doc) => inPrd(candidate, doc)),
  })), null, 2))
} catch (error) {
  console.error('PRD 후보 추출 실패: ' + error.message)
  process.exitCode = 2
}
