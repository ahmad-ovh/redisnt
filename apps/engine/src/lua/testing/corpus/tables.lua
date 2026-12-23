math.randomseed(42) return {math.random(1,1000000),math.random(1,1000000)}
---
return {pcall(math.random,0)}
---
return {pcall(math.random,2,1)}
---
return {pcall(math.random,1,2,3)}
---
return {pcall(table.concat,{1,{},3})}
---
return {pcall(table.concat,{1,2,3},',',1,5)}
---
return {pcall(table.insert,{},1,2,3)}
---
return {pcall(table.insert,{})}
---
return {pcall(table.setn,{},1)}
---
return {pcall(table.insert,1,1)}
---
local t={1,2,3} table.insert(t,10,5) return {#t,t[10],table.remove(t),table.remove({}),table.remove(t,1),t[1],table.maxn(t),table.getn(t)}
---
return {pcall(table.sort,{3,1,'x'})}
---
return {pcall(table.sort,{3,1,2,5,4,7},function(a,b) return true end)}
---
return {pcall(math.floor,'x')}
---
return {tostring(math.floor('3.7')),tostring(math.max(1,'5')),pcall(math.max)}
---
return {pcall(function() return math.floor() end)}
---
return {table.concat({1, 2, 3})}, {table.concat({1, 2, 3}, ', ')}, {table.concat({}, 'x')}, {table.concat({1, 2, 3}, '-', 2)}, {table.concat({1, 2, 3}, '-', 2, 3)}, {table.concat({'a', 1.5, 'b'}, 1)}, table.concat({1, 2}, ',', 3)
---
local t = {} table.insert(t, 'a') table.insert(t, 1, 'b') table.insert(t, 2, 'c') return t, table.remove(t), table.remove(t, 1), t
---
local t = {1, 2, 3, 4, 5} table.remove(t, 2) table.remove(t, 10) return t, #t
---
local t = {5, 2, 8, 1, 9, 3} table.sort(t) local u = {5, 2, 8, 1, 9, 3} table.sort(u, function(a, b) return a > b end) return t, u
---
local t = {'banana', 'apple', 'Cherry', 'date', '10', '9'} table.sort(t) return t
---
local t = {} for i = 1, 60 do t[i] = {k = (i * 7) % 5, i = i} end table.sort(t, function(a, b) return a.k < b.k end) local s = '' for _, v in ipairs(t) do s = s .. v.i .. ' ' end return s
---
return {pcall(table.sort, {1, 'a', 2})}, {pcall(table.sort, {{}, {}})}, {pcall(table.sort, {3, 2, 1}, function() error('cmp') end)}, pcall(table.sort, {1, 2}, 5)
---
local t = {} for i = 1, 100 do t[i] = (i * 37) % 101 end table.sort(t, function(a, b) return a <= b end) return #t
---
return {table.maxn({1, 2, [10] = 1})}, {table.maxn({})}, {table.maxn({[1.5] = 1})}, {table.getn({1, 2, 3})}, {table.foreach({a = 1}, function(k, v) return k .. v end)}, table.foreachi({5, 6}, function(i, v) if i == 2 then return v end end)
---
return {unpack({1, 2, 3})}, {unpack({1, 2, 3}, 2)}, {unpack({1, 2, 3}, 2, 3)}, {unpack({}, 1, 3)}, {select('#', unpack({}, 1, 3))}, unpack({1, nil, 3})
---
return {select('#')}, {select('#', nil, nil)}, select(2, 'a', 'b', 'c'), {select(-2, 'a', 'b', 'c')}, select(5, 'a')
---
return {math.floor(3.7)}, {math.floor(-3.7)}, {math.ceil(3.2)}, {math.ceil(-3.2)}, {math.abs(-5)}, {math.max(1, 5, 3)}, {math.min(4, 2, 8)}, {math.sqrt(16)}, math.pi, math.huge, -math.huge
---
return {math.fmod(7, 3)}, {math.fmod(-7, 3)}, {math.mod(7, 3)}, {math.modf(3.7)}, {math.modf(-3.7)}, {math.modf(5)}, {math.modf(1/0)}, {math.frexp(8)}, {math.frexp(0)}, {math.frexp(-0.3)}, {math.ldexp(0.5, 4)}, {math.pow(2, 10)}, {math.log10(1000)}, {math.exp(0)}, {math.deg(math.pi)}, math.rad(180)
---
return {math.sin(0)}, {math.cos(0)}, {math.tan(0)}, {math.asin(1)}, {math.acos(1)}, {math.atan(1)}, {math.atan2(1, -1)}, {math.sinh(0)}, {math.cosh(0)}, {math.tanh(0)}, math.log(1)
---
math.randomseed(1) local r = {} for i = 1, 10 do r[i] = math.random(1000) end return r, math.random(), math.random(5, 6), math.random(-10, 10)
---
math.randomseed(-7) return math.random(), math.random(2^31 - 1), math.randomseed(2^40 + 3), math.random(100)
---
return {pcall(math.floor)}, {pcall(math.floor, 'x')}, {pcall(math.random, 0)}, {pcall(math.random, 5, 1)}, {pcall(math.max)}, {pcall(math.abs, nil)}, {math.floor('5.5')}, pcall(math.randomseed)
---
local t = {} for i = 1, 40 do t[i * 3] = i end local s = {} for k, v in pairs(t) do s[#s + 1] = k end return table.concat(s, ','), #t
---
local t = {} for _, w in ipairs({'id', 'name', 'data', 'opts', 'timestamp', 'delay', 'priority', 'attempts', 'progress', 'returnvalue', 'stacktrace', 'failedReason'}) do t[w] = #w end return t
---
local t = {} for i = 1, 50 do t['key:' .. i] = i end for i = 1, 50, 3 do t['key:' .. i] = nil end for i = 100, 110 do t['key:' .. i] = i end return t
---
local t = {} for i = -5, 5 do t[i] = i end for i = 0.5, 5 do t[i] = i end return t
---
local t = {1, 2, 3} t[5] = 5 t[4] = 4 t[6] = 6 t[8] = 8 t.x = 1 return #t, t
---
local t = {} for i = 10, 1, -1 do t[i] = i end return #t, t
---
local t = {nil, nil, 3, nil} return #t, t
---
local t = {} for i = 1, 16 do t[i] = i end for i = 16, 9, -1 do t[i] = nil end t.a = 1 return #t, t
---
local t = {} t[('long'):rep(20)] = 1 t[('long'):rep(20) .. 'x'] = 2 t[('long'):rep(40)] = 3 t[''] = 4 return t
---
local t = {} t[1e10] = 1 t[2^31] = 2 t[-1] = 3 t[0] = 4 t[1/3] = 5 t[1e300] = 6 t[-1e-300] = 7 t[math.huge] = 8 return t
---
local t = {x = 1, y = 2} t.x = nil t.z = 3 t.w = 4 t.x = 5 return t
---
local t = {} t[1] = 1 t[2] = 2 t[4] = 4 return #t, table.remove(t), #t, t
---
return {next({})}, {next({5})}, {next({a = 1})}, {next({5, 6}, 1)}, {next({5, 6}, 2)}, {pcall(next, {}, 1)}, pcall(next)
---
return {pcall(ipairs)}, {pcall(pairs, nil)}, {pcall(unpack)}, {pcall(table.concat, 5)}, {pcall(table.concat, {{}})}, {pcall(table.insert, nil, 1)}, {pcall(table.remove, 'x')}, {pcall(table.insert, {}, 'x', 1)}, pcall(select, 'x')
---
local t = {} for i = 1, 300 do t[#t + 1] = i end return #t, table.concat(t, '', 290)
---
return {1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, a = 1, 54, unpack({55, 56})}
