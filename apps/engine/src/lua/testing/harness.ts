import { compile, createState, LuaTable, type LuaState } from '../index.js';

/**
 * Runs a snippet and describes everything observable about its outcome in one string:
 * return values with their types, tables in traversal order, or the error it raised.
 *
 * This is itself a Lua script, because the same text has to run in real Redis when the
 * expected results are recorded. The snippet arrives in ARGV[1] so that its line numbers
 * start at one.
 */
export const DESCRIBE_SCRIPT = `
local format, tostring, type, pairs, concat = string.format, tostring, type, pairs, table.concat
local function show(value, depth)
  local kind = type(value)
  if kind == 'number' then
    if value ~= value then return 'nan' end
    return format('%.17g', value)
  elseif kind == 'string' then
    return format('%q', value)
  elseif kind == 'table' then
    if depth > 6 then return '{...}' end
    local parts = {}
    for k, v in pairs(value) do
      parts[#parts + 1] = '[' .. show(k, depth + 1) .. ']=' .. show(v, depth + 1)
    end
    return '{' .. concat(parts, ',') .. '}#' .. #value
  elseif kind == 'nil' or kind == 'boolean' then
    return tostring(value)
  end
  return kind
end
local function showAll(...)
  local parts = {}
  for i = 1, select('#', ...) do parts[i] = show((select(i, ...)), 0) end
  return concat(parts, ' ')
end
local chunk, message = loadstring(ARGV[1], '@user_script')
if not chunk then return 'syntax error: ' .. message end
return showAll(pcall(chunk))
`;

const describeChunk = compile(DESCRIBE_SCRIPT, '@describe');

export function describeSnippet(source: string, state: LuaState = createState()): string {
  state.setGlobal('ARGV', LuaTable.fromArray([source]));
  return state.call(describeChunk)[0] as string;
}

/** Corpus files hold many snippets, separated by lines that consist of three dashes. */
export function splitCorpus(text: string): string[] {
  return text.replace(/\r\n/g, '\n').split(/\n---\n/).map((snippet) => snippet.trimEnd());
}
