return {pcall(coroutine.yield,1)}
---
return {pcall(function() return coroutine.wrap(function() pcall(coroutine.yield,1) return 5 end)() end)}
---
return {coroutine.resume(coroutine.create(function() return pcall(coroutine.yield,1) end))}
---
return {coroutine.resume(coroutine.create(function() for i in coroutine.yield do end end))}
---
coroutine.yield(1)
---
return {pcall(function() local t=setmetatable({},{__index=function(t,k) coroutine.yield(1) end}) return coroutine.wrap(function() return t.x end)() end)}
---
return {coroutine.wrap(function() return error('x') end)()}
---
local co=coroutine.create(function() end) coroutine.resume(co) return {tostring(coroutine.status(co)),coroutine.resume(co)}
---
local co co=coroutine.create(function() return coroutine.resume(co) end) return {coroutine.resume(co)}
---
return {coroutine.running()==nil and 'nil' or 'x'}
---
local co = coroutine.create(function(a, b) local c = coroutine.yield(a + b) local d, e = coroutine.yield(c * 2) return d + e end)
return {coroutine.resume(co, 1, 2)}, {coroutine.resume(co, 10)}, {coroutine.resume(co, 3, 4)}, {coroutine.resume(co)}, coroutine.status(co)
---
local gen = coroutine.wrap(function() for i = 1, 3 do coroutine.yield(i) end end) return gen(), gen(), gen(), gen(), pcall(gen)
---
local r = {} for v in coroutine.wrap(function() for i = 1, 5 do coroutine.yield(i * i) end end) do r[#r + 1] = v end return r
---
local co co = coroutine.create(function() return coroutine.status(co), coroutine.running() == co end) return coroutine.status(co), coroutine.resume(co)
---
local outer, inner outer = coroutine.create(function() inner = coroutine.create(function() return coroutine.status(outer), coroutine.resume(outer) end) return coroutine.resume(inner) end) return coroutine.resume(outer)
---
local co = coroutine.create(function() error('oops') end) return coroutine.resume(co), coroutine.status(co), coroutine.resume(co)
---
local co = coroutine.create(function() error({code = 5}) end) return coroutine.resume(co)
---
local co = coroutine.create(function() local x = nil return x.y end) return coroutine.resume(co)
---
local function rec(n) if n == 0 then coroutine.yield('bottom') return 'ret' end return (rec(n - 1)) end local co = coroutine.create(rec) return coroutine.resume(co, 100), coroutine.resume(co), coroutine.status(co)
---
local co = coroutine.create(function(...) return select('#', ...), coroutine.yield(...) end) return coroutine.resume(co, 1, nil, nil), coroutine.resume(co, nil, nil)
---
local co = coroutine.create(function() return coroutine.yield(1) end) return coroutine.resume(co), coroutine.resume(co, 'a', 'b')
---
local co = coroutine.create(function() local t = {coroutine.yield()} return #t, t end) coroutine.resume(co) return coroutine.resume(co, 1, 2, 3)
---
local co = coroutine.create(function() local ok, e = pcall(function() error('in') end) coroutine.yield(ok, e) return 'end' end) return coroutine.resume(co), coroutine.resume(co)
---
local co = coroutine.create(function() table.sort({3, 2, 1}, function(a, b) coroutine.yield() return a < b end) end) return coroutine.resume(co)
---
local co = coroutine.create(function() return ('x'):gsub('x', function() coroutine.yield(1) end) end) return coroutine.resume(co)
---
return {pcall(coroutine.create, 1)}, {pcall(coroutine.create)}, {pcall(coroutine.resume, 1)}, {pcall(coroutine.status, nil)}, pcall(coroutine.wrap, print_missing)
---
local producer = coroutine.wrap(function() for _, v in ipairs({'a', 'b', 'c'}) do coroutine.yield(v) end return nil end)
local consumer = coroutine.wrap(function() local s = '' while true do local v = producer() if not v then return s end s = s .. v end end) return consumer()
---
local log = {} local cs = {} for i = 1, 3 do cs[i] = coroutine.create(function() for j = 1, 3 do log[#log + 1] = i * 10 + j coroutine.yield() end end) end
for round = 1, 3 do for i = 1, 3 do coroutine.resume(cs[i]) end end return log
---
local co = coroutine.wrap(function(a) local x = a while true do x = x + coroutine.yield(x) end end) return co(1), co(2), co(3)
---
local co = coroutine.create(coroutine.yield) return pcall(coroutine.status, co)
---
local w = coroutine.wrap(function() error('w') end)
return pcall(function()
  w()
end)
---
return coroutine.resume(coroutine.create(function() setmetatable({}, {__index = function() coroutine.yield() end}).x() end))
