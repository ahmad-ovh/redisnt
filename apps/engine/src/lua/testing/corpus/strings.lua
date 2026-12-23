return {pcall(function() _G.string.foo=1 end)}
---
return {pcall(string.rep)}
---
return {pcall(function() string.rep() end)}
---
return {pcall(function() ('x'):rep({}) end)}
---
return {string.format('%5.2f|%q|%g','3.14159','a\nb\0c\r"',1e20),tostring(1e15),tostring(2^53),tostring(-0)}
---
local a,b=loadstring('return 1','=foo') local c,d=loadstring('x x','=foo') local e,f=loadstring('x x','x x') local g,h=loadstring('x x','abc\ndef')  local i,j=loadstring('x x',('abc '):rep(50)) return {d,f,h,j}
---
return {pcall(tonumber)}
---
return {pcall(tonumber,'10',99)}
---
return {pcall(string.format,'%y',1)}
---
return {pcall(string.format,'%d')}
---
return {pcall(string.format,'%123d',1)}
---
return {string.format('%x|%X|%o|%c|%i|%u|%e|%G|%s|%10s|%-10s|%.2s|%%|%+d|% d|%05d|%#x',-1,255,8,65,3.7,3,12345.678,1e-10,true and 'x','ab','cd','xyz',5,5,5,255)}
---
return {pcall(string.format,'%s',{} and nil)}
---
return {pcall(string.format,'%s',true)}
---
return {pcall(string.format,'%         d',1)}
---
return {string.format('%q',1), string.format('%5q','a')}
---
return {string.format('%a',1)}
---
return {string.format('%s','a\0b')}
---
return {string.format('%10s','a\0b')}
---
return {pcall(string.gsub,'abc','(','')}
---
return {pcall(string.gsub,'abc','%','')}
---
return {pcall(string.gsub,'abc','[a','')}
---
return {pcall(string.gsub,'abc','%1','')}
---
return {pcall(string.gsub,'abc','a)','')}
---
return {pcall(string.gsub,'abc','a','%2')}
---
return {pcall(string.gsub,'abc','a','%')}
---
return {pcall(string.gsub,'abc','a','%x')}
---
return {pcall(string.gsub,'abc','a',function() return {} end)}
---
return {pcall(string.gsub,'abc','a')}
---
return {pcall(string.gsub,'abc','%f','')}
---
return {pcall(string.gsub,'abc','%b','')}
---
return {pcall(string.gfind,'abc','b')}
---
return {pcall(string.char,256)}
---
return {pcall(string.char,-1)}
---
return {pcall(string.rep,'x',-1)}
---
return {string.find('abc','b',-10),string.find('abc','',10),string.find('abc','',4),string.find('a.c','.',1,true),string.match('  x ','^%s*(.-)%s*$'),string.match('abc','()b()')}
---
return {string.byte('abc',1,-1),string.byte('abc',10),string.sub('abc',-2),string.sub('abc',2,10),string.sub('abc',0)}
---
return {('hello world'):find('o w')}, {('hello'):find('l')}, {('hello'):find('xyz')}, {('hello'):find('')}, {('hello'):find('l', -2)}, {('a+b'):find('+', 1, true)}, ('a.b'):find('%.')
---
return {('hello world from lua'):match('^(%w+)')}, {('key = value'):match('^(%w+)%s*=%s*(%w+)$')}, ('2024-01-02'):match('(%d+)-(%d+)-(%d+)')
---
local r = {} for w in ('one two  three'):gmatch('%a+') do r[#r + 1] = w end for k, v in ('a=1, b=2'):gmatch('(%w+)=(%w+)') do r[k] = v end return r
---
local r = {} for p in ('abc'):gmatch('()') do r[#r + 1] = p end for s in ('abc'):gmatch('x*') do r[#r + 1] = s end for s in ('aab'):gmatch('^a') do r[#r + 1] = s end return r
---
return {('hello world'):gsub('o', '0')}, {('hello'):gsub('', '-')}, {('hello world'):gsub('%w+', '%0 %0', 1)}, {('abc'):gsub('%w', '%%%0')}, ('hello'):gsub('l+', function(s) return #s end)
---
return {('$name is $age'):gsub('%$(%w+)', {name = 'Bob', age = 42})}, {('$x'):gsub('%$(%w+)', {})}, {('abc'):gsub('b', function() return false end)}, ('abc'):gsub('(a)(b)(c)', '%3%2%1')
---
return {('THE (quick) fox'):find('%((%a+)%)')}, {('f(a(b)c)d'):match('%b()')}, {('THE (quick) fox'):gsub('%f[%a]%a+', string.lower)}, ('[[x]]'):match('%[%[(.-)%]%]')
---
return {('  trim  '):gsub('^%s+', '')}, {('  trim  '):match('^%s*(.-)%s*$')}, {('a,b,,c'):gsub(',', ';')}, ('path/to/file.txt'):match('([^/]+)%.(%w+)$')
---
return {('abc123'):match('%a+')}, {('abc123'):match('%d+')}, {('abc_123'):match('[%w_]+')}, {('a-b'):match('[a%-]+')}, {('a]b'):match('[]]')}, {('a^b'):match('[%^]')}, {('x'):match('[^%s]')}, ('a-z'):match('[a-]+')
---
return {('aaa'):match('a-')}, {('aaa'):match('a-$')}, {('aaab'):match('a*b')}, {('aaab'):match('a+b')}, {('b'):match('a?b')}, {('ab'):match('a?b')}, {('abab'):match('(ab)%1')}, ('"x" \'y\''):match('(["\']).-%1')
---
return {('\0a\0'):match('%z')}, {('\0a\0'):find('a')}, {('a\0b'):find('\0')}, {('a\0b'):find('[%z]')}, #('a\0b'):gsub('%z', 'x')
---
return {('x'):match('.', 5)}, {('abc'):match('b', 2)}, {('abc'):match('^b', 2)}, {('abc'):find('^b')}, {('abc'):find('c$')}, {('a$c'):find('$c')}, ('abc'):find('b()')
---
return {pcall(string.match, 'x', '[a')}, {pcall(string.match, 'x', '%')}, {pcall(string.match, 'x', '(x')}, {pcall(string.match, 'x', 'x)')}, {pcall(string.match, 'x', '%2')}, {pcall(string.match, 'x', '[%')}, {pcall(string.match, 'x', '[]')}, pcall(string.match, 'x', '%bx')
---
return {pcall(string.match, ('a'):rep(40), ('(a)'):rep(33))}, select('#', ('a'):rep(40):match(('(a)'):rep(32)))
---
return {('\225\193z'):upper()}, {('ABC\192'):lower()}, {('\225'):match('%a')}, {('\160'):match('%s')}, ('\200'):match('[\190-\210]')
---
return {('abc'):sub(2)}, {('abc'):sub(-1)}, {('abc'):sub(2, 1)}, {('abc'):sub(0, 0)}, {('abc'):sub(-100, 100)}, {('abc'):sub(2, -2)}, {('abc'):sub(4)}, {('abc'):sub(1.9, 2.9)}, ('abc'):sub('2')
---
return {('abc'):byte()}, {('abc'):byte(2)}, {('abc'):byte(-1)}, {('abc'):byte(1, 3)}, {('abc'):byte(0)}, {('abc'):byte(4)}, {string.char()}, {string.char(72, 105)}, ('\255'):byte()
---
return {('ab'):rep(3)}, {('ab'):rep(0)}, {('ab'):rep(-1)}, {('ab'):rep(2.7)}, {('abc'):reverse()}, {(''):reverse()}, {('AbC'):lower()}, {('AbC'):upper()}, {('abc'):len()}, (5):type()
---
return string.format('%d %5d|%-5d|%05d|%+d|% d|%.3d|%5.3d|%-+5d|%d', 3, 42, 42, 42, 42, 42, 7, 7, 7, -3.9)
---
return string.format('%x %X %#x %#X %o %#o %08x %-8x| %.4x %u', 255, 255, 255, 255, 8, 8, 255, 255, 10, 3e9)
---
return string.format('%x %x %d %d %u %d', -1, 2^40, 2^53, -2^63, 2^63, 1e10)
---
return string.format('%f %.2f %.0f %10.3f|%-10.1f|%+.1f|%010.2f|% .1f|%#.0f', 1/3, 2.345, 2.5, 3.14159, 2.25, 1.05, -3.14159, 0.5, 3)
---
return string.format('%.0f %.0f %.0f %.0f %.1f %.1f %.2f %.3f %.0f', 0.5, 1.5, 2.5, 3.5, 0.25, 0.35, 1.005, 1.0005, 1e22)
---
return string.format('%e %.0e %.3E %#.0e %12.2e|%g %g %g %g %g %g', 12345.678, 15000, 0.00012345, 3, 1.5, 100000, 1000000, 1e-4, 1e-5, 0.1, 123456789)
---
return string.format('%.3g %.10g %#g %G %.0g %.17g %.14g %.14g %+g %05g', 1234.5, 0.1, 1.5, 1e-20, 15, 0.1, 0.1 + 0.2, 2^53, 1, 2.5)
---
return string.format('%f %e %g %5.1f|%05d %F', 1/0, -1/0, 1/0, 1/0, 3, 1)
---
return string.format('%5g|%-5g|%05g|%d', 1/0, -1/0, 1/0, 1/0)
---
return string.format('%s %10s|%-10s|%.2s|%5.1s|%s %s', 'a', 'b', 'c', 'def', 'ghi', 1.5, 10)
---
return {string.format('%q', 'a "quoted" \\ line\nnext\r\0\1\200')}, {string.format('%q', 1.5)}, {string.format('%c%c%c', 76, 117, 97)}, string.format('%5c|%-3c|', 65, 66)
---
return {pcall(string.format)}, {pcall(string.format, '%')}, {pcall(string.format, '%d', 'x')}, {pcall(string.format, '%s')}, {pcall(string.format, '%s', {})}, {pcall(string.format, '%-+ #0-d', 1)}, {pcall(string.format, '%.123f', 1)}, {pcall(string.format, '%z', 1)}, pcall(string.format, '%d', '10')
---
return {string.format('%%')}, {string.format('100%%')}, string.format('%5%', 1)
---
return #string.format('%s', ('x'):rep(200)), #string.format('%250s', 'x')
---
return #string.format('%99s', 'x'), #string.format('%99.99f', 1/3), {string.format('%.20f', 0.1)}, {string.format('%.99f', 1e-10)}, {string.format('%.50g', 0.1)}, string.format('%.30e', 1/3)
---
return {tonumber('10')}, {tonumber('1e3')}, {tonumber('  12  ')}, {tonumber('12a')}, {tonumber('0x1F')}, {tonumber('-0x10')}, {tonumber('- 1')}, {tonumber('+5')}, {tonumber('1e400')}, {tonumber('.')}, {tonumber('1.5.2')}, {tonumber(nil)}, {tonumber({})}, tonumber(true)
---
return {tonumber('7', 8)}, {tonumber('8', 8)}, {tonumber('ZZ', 36)}, {tonumber('0xff', 16)}, {tonumber('ff', 16)}, {tonumber(' 11 ', 2)}, {tonumber('', 10)}, {tonumber('', 2)}, {tonumber('-7', 8)}, {tonumber(10, 16)}, {tonumber('1.5', 16)}, {pcall(tonumber, {}, 16)}, {pcall(tonumber, '1', 1)}, {tonumber('99999999999999999999', 11)}, {tonumber('0x', 16)}, tonumber('z', 16)
---
return {pcall(string.rep)}, {pcall(string.rep, 'x')}, {pcall(string.sub)}, {pcall(string.sub, 'x')}, {pcall(string.len, {})}, {pcall(string.upper)}, {pcall(string.byte, nil)}, {pcall(string.find, 'x')}, {pcall(string.gsub, 'x', 'x')}, pcall(string.gmatch, 'x')
---
return {pcall(function() return ('x'):bad() end)}, {pcall(function() return ('x'):rep() end)}, {pcall(function() local s = 'x' return s.y.z end)}, {pcall(function() string.sub() end)}, pcall(function() local f = string.sub f() end)
---
return {('x'):rep(3, ',')}, {('%s'):rep(2)}, #('ab'):rep(1000)
---
return {('one;two;;four'):gsub(';;', ';nil;')}, {('abc'):gsub('.', {a = 1, b = true})}, ('abc'):gsub('.', {a = false})
---
return {pcall(string.gsub, 'abc', '.', {b = true})}, {pcall(string.gsub, 'abc', '.', function() return {} end)}, {pcall(string.gsub, 'abc', '(.)', '%2')}, {('abc'):gsub('.', '%1')}, {('abc'):gsub('b', '%%')}, ('x y'):gsub('(%w) (%w)', '%2 %1')
---
return {('abc'):gsub('', '')}, {('abc'):gsub('$', 'x')}, {('abc'):gsub('^', 'x')}, {('aaa'):gsub('^a', 'b')}, {('abc'):gsub('b*', 'x')}, {('abc'):gsub('.', '', 0)}, ('abc'):gsub('.', '', -1)
---
return string.gfind == string.gmatch, {('a.b.c'):gsub('%.', '/')}, {('CamelCaseString'):gsub('(%u)', ' %1')}, ('hello world'):gsub('(%w)(%w*)', function(a, b) return a:upper() .. b end)
---
return '1' + 1, '1' .. 1, 1 .. '', -1 .. '', 2^63 .. '', 1e300 * 1e10 .. '', '5' * '2'
---
return {('%a'):find('%', 1, true)}, {('a%b'):find('%%')}, {('a\nb'):match('a.b')}, {('a\nb'):match('(.-)\n')}, ('x=1'):match('(%w)=(%d)')
---
return tostring(2^31), tostring(2^32), tostring(1e13), tostring(99999999999999), tostring(999999999999999), tostring(0.1 + 0.2), tostring(100 / 3), tostring(1e-10), tostring(123.456e10), tostring(5 % 3.5)
