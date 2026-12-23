return {pcall(function() x=1 end)}
---
return {pcall(function() return y end)}
---
return {pcall(rawset,_G,'a',1)}
---
return {pcall(setmetatable,_G,{})}
---
return {pcall(function() ('x').rep({}) end)}
---
return {pcall(function() for i in nil do end end)}
---
return {pcall(function() local a,b return (a or b).x end)}
---
return {pcall(function() local a,b return (a or b)() end)}
---
return {pcall(function() local a,b return a.b.c end)}
---
return {pcall(function() local a={} return a[1][2] end)}
---
return {pcall(function() local a={} return a.x.y.z end)}
---
return {pcall(function() local a={} a.x.y=1 end)}
---
return {pcall(function() local a={} a:foo() end)}
---
return {pcall(function() local a={} return a..'x' end)}
---
return {pcall(function() local a={} return 1+a.b end)}
---
return {pcall(function() local a={} return 1<a end)}
---
return {pcall(function() return {}<{} end)}
---
return {pcall(function() return #5 end)}
---
return {pcall(function() local a={} a[nil]=1 end)}
---
return {pcall(function() local a={} a[0/0]=1 end)}
---
local n=0 local function f() n=n+1 local a,b=pcall(f) if not a then return b end return b end return {f(),n}
---
return {loadstring('x=')}
---
error('boo')
---
error({err='x'})
---
error()
---
local a = {} 
return a.b.c
---
return {pcall(function() local t={} t.a.b.c=1 end)}
---
return {pcall(load,'return 1')}
---
return {pcall(function() local x='a'+1 end)}
---
return {pcall(function() local x={} ; x=x.y+x.z end)}
---
return {pcall(function() local x={} ; x=x.y..x.z end)}
---
return {pcall(function() local x={} ; x=-x end)}
---
return {pcall(function() local x={} ; for i=x,1 do end end)}
---
return {pcall(function() for i=1,'x' do end end)}
---
return {pcall(function() for i=1,2,{} do end end)}
---
local c=0 for i='1','3' do c=c+i end return c
---
return {pcall(function() return ('x').y.z end)}
---
return {pcall(function() local x=5; return x.y end)}
---
return {pcall(function() local x=5; x.y=1 end)}
---
return {pcall(error,'a',1)}
---
return {pcall(error,'a',2)}
---
return {pcall(function() error('a',2) end)}
---
return {pcall(function() local function f() error('a',2) end f() end)}
---
return {pcall(function() local function f() error('a',0) end f() end)}
---
return {xpcall(function() local x=nil; x() end,function(e) return 'H'..e end)}
---
return {xpcall(function() local x=nil; x() end,function(e) error('q') end)}
---
return {xpcall(function() return 1,2 end)}
---
return {pcall()}
---
return {pcall(setmetatable,1,{})}
---
return {pcall(setmetatable,{},1)}
---
return {pcall(setmetatable,setmetatable({},{__metatable=1}),{})}
---
return {pcall(ipairs)}
---
return {pcall(next,{},'x')}
---
return {pcall(unpack,{},1,1e7)}
---
return {pcall(unpack,{},1,7990)}
---
return {pcall(select,0)}
---
return {select(-1,1,2,3)}
---
return {pcall(select,-5,1)}
---
return {pcall(rawget,1,2)}
---
return {pcall(getfenv,99)}
---
return {pcall(assert,false)}
---
return {pcall(assert,nil,'msg')}
---
return {pcall(assert,nil,{})}
---
return {pcall(assert)}
---
return {_VERSION, type(collectgarbage('count')), collectgarbage(), type(gcinfo()), pcall(collectgarbage,'zz')}
---
local t={} t[1]=1 t[2]=2 t[4]=4 return {#t, #{1,2,nil,4}, #{nil,nil,3}, #{n=1,1,nil}, #{nil}, #{nil,2}}
---
local f=function() return x end setfenv(f,{x=5}) return f()
---
return {tostring(_G._G==_G), tostring(getfenv()==_G), tostring(getfenv(0)==_G)}
---
return {pcall(setfenv,1,{})}
---
setfenv(1,{}) return x
---
local fns = {} for i = 1, 3 do local j = i fns[i] = function() j = j + 1 return i, j end end
return fns[1](), fns[1](), fns[2](), select(2, fns[3]())
---
local function counter() local n = 0 return function() n = n + 1 return n end, function() return n end end
local inc, get = counter() inc() inc() return get()
---
local function f(...) return select('#', ...), ... end return f(nil, nil), (f(1, 2)), f()
---
local function f(...) local a, b, c = ... return a, b, c, {...} end return f(1, nil, 3, nil)
---
local function f(...) return arg.n, arg[1], arg[2] end return f('a', nil, 'c')
---
local function f(...) local x = ... return arg end return f('a')
---
local t = {f = function(self, x) return self.v + x end, v = 10} return t:f(5), t.f({v = 1}, 2)
---
local i, t = 1, {} i, t[i] = i + 1, 20 return i, t[1], t[2]
---
local a, b, c = 1, 2, 3 a, b, c = c, a, b return a, b, c
---
local a, b, c = (function() return 1, 2, 3 end)() return a, b, c
---
local a, b, c = (function() return 1, 2, 3 end)(), 10 return a, b, c
---
local a, b = ((function() return 1, 2 end)()) return a, b
---
local t = {(function() return 1, 2, 3 end)(), (function() return 1, 2, 3 end)()} return #t, t
---
local x = 5 do local x = x + 1 x = x + 1 end return x
---
local s = 0 for i = 10, 1, -3 do s = s * 10 + i end return s
---
local s = {} for i = 1, 0 do s[#s + 1] = i end for i = 1, 3 do local i = i * 2 s[#s + 1] = i end return s
---
local s = {} for i = 0.1, 0.5, 0.1 do s[#s + 1] = i end return s
---
local n = 0 for i = 1, math.huge do n = i if i == 5 then break end end return n
---
local i = 0 repeat local j = i i = i + 1 until j == 3 return i
---
local fs = {} local i = 0 repeat local j = i fs[#fs + 1] = function() j = j + 1 return j end i = i + 1 until j >= 2
return fs[1](), fs[1](), fs[2](), fs[3]()
---
local i = 0 while true do i = i + 1 if i > 3 then break end end return i
---
return 1 and 2, nil and 1, false or nil, nil or false, 1 or error('no'), false and error('no'), not nil, not 0
---
local x, y = nil, 3 local r = x and x.z or y return r, x == nil and 'n' or 's'
---
local x = 1 x = x == 1 and x + 1 or x return x
---
local a = false local b = a == false and (a or 'z') return b
---
return 2 ^ 3 ^ 2, -2 ^ 2, not 1 == 2, 1 .. 2 == '12', 2 * 3 % 4, -3 % 5, 3 % -5, 5.5 % 2, -5.5 % 2
---
return 1 < 2, 'a' < 'b', 'a' < 'B', 'Z' < 'a', '' < 'a', 'a\0b' < 'a\0c', '10' < '9', 2 <= 2, 'a' >= 'a'
---
return 1 == 1.0, '1' == 1, 0 == -0, 1/0 == math.huge, 0/0 == 0/0, 0/0 ~= 0/0
---
local n = 0/0 return n < 1, n > 1, n <= 1, n >= 1, not (n < 1), not (n >= 1)
---
return '10' + 5, '0x10' * 2, ' 3 ' - 1, '2' ^ '3', -'4', 10 .. '', 1.5 .. 'x'
---
return pcall(function() return 1 + 'abc' end)
---
return 1e15, 1e14, 123456789012345, 0.1, 1/3, 1e100, -1e-7, 5e-324, 1.7976931348623157e308
---
return tostring(1e15), tostring(1e14), tostring(123456789012345), tostring(0.1), tostring(1/3), tostring(1e100), tostring(-1e-7), tostring(1e-5), tostring(0.0001), tostring(12345678901234.5), tostring(3.14159265358979), tostring(100), tostring(-0.5), tostring(1/0), tostring(-1/0)
---
return 0x10, 0xff, 1e2, .5, 3., 3e-2, 0xA
---
local t = {1, 2, 3, n = 5, [10] = 7, ['a b'] = 8; 9} return t
---
local t = {} t.x, t.y = 1 return t.x, t.y
---
local mt = {__index = function(t, k) return k .. '!' end} local t = setmetatable({a = 1}, mt) return t.a, t.b, t[1], rawget(t, 'b')
---
local base = {x = 1} local mid = setmetatable({y = 2}, {__index = base}) local t = setmetatable({}, {__index = mid}) return t.x, t.y, t.z
---
local log = {} local t = setmetatable({}, {__newindex = function(t, k, v) rawset(t, k, v * 2) log[#log + 1] = k end}) t.a = 1 t.a = 5 t.b = 2 return t, log
---
local store = {} local t = setmetatable({}, {__newindex = store}) t.a = 1 return rawget(t, 'a'), store.a
---
local V = {} V.__index = V
V.__add = function(a, b) return 'add' end V.__sub = function() return 'sub' end V.__mul = function() return 'mul' end
V.__div = function() return 'div' end V.__mod = function() return 'mod' end V.__pow = function() return 'pow' end
V.__unm = function() return 'unm' end V.__concat = function(a, b) return 'cat' .. type(a) .. type(b) end V.__len = function() return 42 end
V.__call = function(self, ...) return 'call', ... end V.__tostring = function() return 'V!' end
local v = setmetatable({}, V)
return v + 1, 1 + v, v - v, v * 2, 2 / v, v % 1, 2 ^ v, -v, v .. 'x', 'x' .. v, 1 .. v, #v, {v(1, 2)}, tostring(v)
---
local mt = {} mt.__eq = function(a, b) return a.v == b.v end mt.__lt = function(a, b) return a.v < b.v end
local function n(v) return setmetatable({v = v}, mt) end
return {n(1) == n(1)}, {n(1) ~= n(1)}, {n(1) == n(2)}, {n(1) < n(2)}, {n(1) > n(2)}, {n(1) <= n(1)}, {n(2) <= n(1)}, {n(1) >= n(2)}, {rawequal(n(1), n(1))}, n(1) == 1
---
local mt = {__le = function() return 'yes' end} local a, b = setmetatable({}, mt), setmetatable({}, mt) return a <= b, a >= b, pcall(function() return a < b end)
---
local a, b = setmetatable({}, {__lt = function() return true end}), setmetatable({}, {__lt = function() return true end}) return pcall(function() return a < b end)
---
local a, b = setmetatable({}, {__eq = function() return true end}), setmetatable({}, {__eq = function() return true end}) return a == b
---
local t = setmetatable({}, {__call = function(self, a) return a end}) return pcall(t, 5), (t(7))
---
local t = setmetatable({}, {__call = setmetatable({}, {__call = function() end})}) return pcall(function() t() end)
---
local t = setmetatable({}, {__metatable = 'locked'}) return getmetatable(t), pcall(setmetatable, t, nil)
---
return getmetatable('').__index == string, {('x'):upper()}, {('%d'):format(5)}, #'abc'
---
local t = {} t = setmetatable(t, {__index = t}) return pcall(function() return t.x end)
---
local function loop(n) if n == 0 then return 'done' end return loop(n - 1) end return loop(100000)
---
local function depth(n) if n == 0 then return 0 end return 1 + depth(n - 1) end return depth(10000)
---
local a, b local function even(n) if n == 0 then return true end return b(n - 1) end b = function(n) if n == 0 then return false end return even(n - 1) end return even(10001)
---
local function f(n) if n == 0 then error('deep') end f(n - 1) end return pcall(f, 5000)
---
local t = setmetatable({}, {__index = function(t, k) return t[k - 1] end}) return pcall(function() return t[1000] end)
---
local ok, e = pcall(function() local t = nil
  t.x =
    5
end) return e
---
local ok, e = pcall(function()
  local s = 'a' ..
    {} ..
    'b'
end) return e
---
local ok, e = pcall(function()
  foo
  .bar
  .baz
  ()
end) return e
---
local ok, e = pcall(function()
  local t = {}
  return t.a
    .b
end) return e
---
local ok, e = pcall(function()
  string.rep(
    'x',
    {}
  )
end) return e
---
local ok, e = pcall(function()
  for i = 1,
    'x'
  do
  end
end) return e
---
local ok, e = pcall(function()
  local x = 1 +
    nil
end) return e
---
local t = {} local u = t return pcall(function() return t.x.y end), pcall(function() t.x.y = 1 end), pcall(function() t() end), pcall(function() t.x() end), pcall(function() t:x() end), pcall(function() return -t.x end), pcall(function() return #t.x end), pcall(function() return t.x .. 'a' end), pcall(function() return 'a' .. t.x end)
---
local t = {a = {}} return select(2, pcall(function() t.a.b.c = 1 end)), select(2, pcall(function() local x = 'k' return t[x][x] end)), select(2, pcall(function() return t.a[1][2] end))
---
return select(2, pcall(function() local a = 1 a.b.c = 2 end)), select(2, pcall(function() local a = 1 return a.b end)), select(2, pcall(function() local a = 1 return a() end)), select(2, pcall(function() return (1)() end)), select(2, pcall(function() return ('x')() end)), select(2, pcall(function() return {} + 1 end))
---
return select(2, pcall(function() return 1 < 'x' end)), select(2, pcall(function() return nil > 1 end)), select(2, pcall(function() return {} <= {} end)), select(2, pcall(function() return true < false end)), select(2, pcall(function() return 'a' >= 1 end))
---
return {pcall(error)}, {pcall(error, nil)}, {pcall(error, {1})}, {pcall(error, 5)}, {pcall(error, 'x', 0)}, pcall(error, true)
---
local function f() error('lvl2', 2) end local function g()
  f()
end return pcall(g)
---
local function f() error('lvl3', 3) end local function g() f() end
return pcall(function()
  g()
end)
---
local function f() return error('tail', 2) end local function g() return f() end return pcall(g)
---
return {pcall(pcall, error, 'x')}, {pcall(pcall)}, pcall(pcall, pcall, error)
---
return {pcall(error, {err = 'boom'})}, {pcall(error, {err = 5})}, {pcall(error, {err = {}})}, xpcall(function() error({err = 'boom'}) end, function(e) return e end)
---
return {xpcall(function() error('a') end, function(e) return e .. '|b', 2 end)}, xpcall(function() return 1, 2 end, error)
---
return {xpcall(error, nil)}, xpcall(error, function(e) return tostring(e) end)
---
local t = {10, 20, 30, nil, 50} local n = 0 for i, v in ipairs(t) do n = n + v end return n
---
local s = '' for k, v in pairs({5, 6, a = 1, b = 2, c = 3, [100] = 4, [1.5] = 9, [true] = 0}) do s = s .. tostring(k) .. '=' .. v .. ';' end return s
---
local t = {} for i = 1, 20 do t['k' .. i] = i end for k in pairs(t) do t[k] = nil end return next(t), t
---
local t = {a = 1, b = 2, c = 3, d = 4} local s = '' for k, v in pairs(t) do t[k] = v * 2 s = s .. k end return s, t
---
local s = {} for a, b, c, d in (function(st, c) if c < 3 then return c + 1, st, c end end), 'st', 0 do s[#s + 1] = {a, b, c, d == nil} end return s
---
for i in 5 do end
---
local x; for i in x do end
---
local t = {} for i in t.x do end
---
local t = {} for i = 1, 100 do t[i] = i end for i = 1, 90 do t[i] = nil end return #t, next(t)
---
local t = {} for i = 1, 10 do t[i] = i end t[5] = nil return #t
---
local t = {n = 1} t[3] = 3 t[2] = 2 t[1] = 1 return #t, t
---
local f = loadstring('local a, b = ... return b, a') return f(1, 2)
---
local n = 0 local f = load(function() n = n + 1 return ({'return ', '4', '2'})[n] end) return f()
---
return select(2, loadstring('return +')), select(2, loadstring('for')), select(2, load(function() error('rd') end))
---
return type(nil), type(1), type('x'), type({}), type(type), type(true), type(coroutine.create(function() end)), type(cjson.null)
---
local a <const> = 1
---
goto = 1 return goto
---
return {rawequal('a', 'a')}, {rawequal({}, {})}, {rawequal(1, 1)}, pcall(rawequal, 1)
---
local function f(a, b, ...) return a, b, select('#', ...) end return f(), f(1), f(1, 2, 3, 4)
---
local function f() return 1, 2, 3 end local t = {f(), f(), x = f(), f()} return t
---
local function f() return end return (f()), f(), select('#', f()), select('#', (f()))
---
local a = {} local b = {a, a} return #b, b[1] == b[2]
---
return #'\0\0\0', '\65\066\x', '\a\b\f\v' == '\7\8\12\11', [[
x]], [==[
]]]==], 'a\
b'
---
return _G._G == _G, _VERSION, {rawget(_G, 'nope')}, {pcall(function() return nope end)}, pcall(function() nope = 1 end)
---
return {pcall(rawset, string, 'x', 1)}, {pcall(function() table.x = 1 end)}, {pcall(table.insert, string, 1)}, {pcall(setmetatable, string, {})}, pcall(function() cjson.encode = nil end)
---
local e = setmetatable({}, {__index = _G}) local f = function() y = 5 return y, tostring(1) end setfenv(f, e) return f(), e.y, getfenv(f) == e, getfenv(1) == _G
---
local a, a = 1, 2 return a
---
local function a() return 'outer' end local r = {} do local function a(n) if n then return a() end return 'inner' end r[1] = a(true) end r[2] = a() return r
---
return -2^-2, 2^0.5, 7 % 0, -7 % math.huge, 5 % math.huge, 0 / -1
---
local t = {[1] = 'a', 'b'} return t[1]
---
local t = {} t[1.0] = 'x' t['1'] = 'y' t[2^53] = 'z' return t[1], t['1'], t[2^53], #t
---
local x = 1 local function f() x = x + 1 return x end return x + f(), f() + x, x .. f(), {x, f(), x}
---
local s = 0 for i = 1, 3 do for j = 1, 3 do if j == 2 then break end s = s + i * j end end return s
---
return (function(...) return ... end)(1, 2, 3)
---
return ((function(...) return ... end)(1, 2, 3))
---
local t = {f = {g = {}}} function t.f.g.h(a) return a end function t.f.g:m(a) return self == t.f.g, a end return t.f.g.h(1), t.f.g:m(2)
---
return tostring(nil), tostring(true), tostring('x'), pcall(tostring)
---
local t = setmetatable({}, {__tostring = function() return 5 end}) return tostring(t)
---
if nil then return 1 elseif false then return 2 elseif 0 then return 3 else return 4 end
---
do return 1 end
---
return
---
return;
---
local t = {} t[#t + 1], t[#t + 2] = 'a', 'b' return t
---
local a = 1; local b = 2;
return a + b;
