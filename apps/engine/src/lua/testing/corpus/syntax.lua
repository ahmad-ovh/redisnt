x =
---
x
---
x x
---
return return
---
if x then
---
if x
then
---
for i = 1 do end
---
for i, j = 1, 2 do end
---
for 1 = 1, 2 do end
---
for i in do end
---
while true do
---
repeat x = 1
---
function f(a, b
---
function f(a,) end
---
function f(1) end
---
function f(..., a) end
---
local function f.a() end
---
local 1 = 2
---
return 'abc
---
return "abc
def"
---
return 'abc\
---
return 'abc\300'
---
return [[abc
---
return [==[abc]=]
---
return [=abc
---
return [[a[[b]]c]]
---
--[[ never closed
---
--[==[ closed ]] ]==] return 1
---
--[x return 1
return 2
---
return 1x
---
return 1..2
---
return 0x
---
return 1e
---
return 1e+
---
return 3.4.5
---
return 0xg
---
return @
---
return a!b
---
return ~1
---
return 1 ~ 2
---
x = }
---
x = {1, 2
---
x = {1, 2

---
x = {a=}
---
x = {[1]}
---
x = {[1}
---
x = (1
---
x = (1

y = 2
---
f(
---
f(1,
---
f(1 2)
---
local a = f
(1)
---
a.b:c = 1
---
a:b
---
a.1 = 2
---
a..b = 1
---
(a) = 1
---
(a).b = 1
---
f() = 1
---
f(), a = 1, 2
---
a, f() = 1, 2
---
1 = 2
---
'x' = 2
---
('x'):y() = 2
---
break
---
while true do break x = 1 end
---
while true do local f = function() break end end
---
return ...
---
local function f() return ... end
---
end
---
return 1 end
---
return 1 x = 2
---
else
---
if x then else elseif y then end
---
local x = function() end end
---
function() end
---
return function f() end
---
and
---
return not
---
return -
---
return #
---
return {} {}
---
return 'a' 'b'
---
return f 'a' {1} (2)
---
x = 1 = 2
---
local function
---
local
---
local x,
---
local x =
---
a.
---
a[
---
a[1
---
x = 1;; y = 2
---
;
---
x = a b
---
return "\q\z"
---
x = 'a' .. 
---
x = nil.y
---
x = {}.y
---
x = 5.y
---
return	1 -- tab
---
return 1 $
---
goto x
---
::x::
---
return 1 // 2
---
return 1 & 2
---
return a.end
---
return {end = 1}
---
for i = 1, 2, 3, 4 do end
---
for a.b in c do end
