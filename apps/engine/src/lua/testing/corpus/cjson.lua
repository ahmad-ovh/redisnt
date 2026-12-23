return cjson.encode({a=1,b=2,c=3,foo='bar',baz={1,2,3}})
---
return {pcall(cjson.encode,{[1]=1,[100]=2})}
---
return {pcall(cjson.encode,{pcall})}
---
return {pcall(cjson.encode,{[true]=1})}
---
return {pcall(cjson.encode,0/0)}
---
return {pcall(cjson.encode)}
---
return {pcall(cjson.encode,1,2)}
---
return {pcall(cjson.decode,'{"a":1,}')}
---
return {pcall(cjson.decode,'[1,2')}
---
return {pcall(cjson.decode,'')}
---
return {pcall(cjson.decode,'nul')}
---
return {pcall(cjson.decode,'"\\x"')}
---
return {pcall(cjson.decode,'"abc')}
---
return {pcall(cjson.decode,'{a:1}')}
---
return {pcall(cjson.decode,'1 2')}
---
return {pcall(cjson.decode,'"\\ud800"')}
---
return {pcall(cjson.decode,'01')}
---
return {pcall(cjson.decode,'0x10')}
---
return {pcall(cjson.decode,'-')}
---
return {pcall(cjson.decode,'[NaN,Infinity,-inf,nan]')}
---
return {tostring(cjson.decode('0x10')),tostring(cjson.decode('1e5')),tostring(cjson.decode('-Infinity')),cjson.decode('"\\u20ac\\ud83d\\ude00"')}
---
return {pcall(cjson.decode,'a\0b')}
---
return {pcall(cjson.decode,'"a\nb"')}
---
return {pcall(cjson.decode,'\0a')}
---
return cjson.encode({1.5,1e100,-0,'\1\127/"\\\n',{},{{}},cjson.null,1e14,123456789012345})
---
return {cjson.encode_max_depth(),cjson.decode_max_depth(),cjson.encode_number_precision(),tostring(cjson.encode_keep_buffer()),tostring(cjson.encode_invalid_numbers()),tostring(cjson.decode_invalid_numbers()),pcall(cjson.encode_number_precision,20)}
---
return {cjson.encode_sparse_array()}
---
return {pcall(cjson.encode_sparse_array,1,2,3,4)}
---
return {pcall(cjson.encode_sparse_array,'x')}
---
return {pcall(cjson.encode_invalid_numbers,'x')}
---
return {pcall(cjson.encode_max_depth,0)}
---
return {pcall(function() local t={} t.t=t return cjson.encode(t) end)}
---
return {pcall(cjson.decode,('['):rep(1001))}
---
local c=cjson.new() c.encode_invalid_numbers(true) local a=c.encode({0/0,1/0,-1/0}) c.encode_invalid_numbers('null') return {a,c.encode({0/0}),tostring(cjson==c),type(c.null)}
---
return {cmsgpack.pack(1,-1,-33,128,65536,2^32,2^53,1.5,1.1,'abc',true,nil,{1,2},{a=1},{},cjson.null,-129,-40000,-2^40,2^63,2^64,-2^63)}
---
return {cjson.encode({})}, {cjson.encode({1, 2, 3})}, {cjson.encode({a = 1})}, {cjson.encode('x')}, {cjson.encode(1.5)}, {cjson.encode(true)}, {cjson.encode(nil)}, {cjson.encode({1, nil, 3})}, {cjson.encode({[1] = 1, [3] = 3})}, cjson.encode({[2] = 1})
---
return cjson.encode({id = 1, name = 'x', data = {foo = 'bar', list = {1, 2}}, opts = {delay = 5, attempts = 3, priority = 0}, timestamp = 1700000000000})
---
return {cjson.encode({[1.5] = 'a', [-1] = 'b', x = 'c'})}, {cjson.encode({1, 2, x = 3})}, {cjson.encode({['1'] = 1})}, {cjson.encode({[10] = 1})}, {pcall(cjson.encode, {[11] = 1})}, cjson.encode({[1] = 1, [5] = 1})
---
return {cjson.encode('\0\1\31 "\\/\127\128\255\t\n\r\b\f')}, cjson.encode('\195\169')
---
return cjson.decode('{"a":[1,2,{"b":null}],"c":"d","e":true,"f":false,"g":-1.5e3}')
---
return {cjson.decode('[]')}, {cjson.decode('{}')}, {cjson.decode(' [ 1 , 2 ] ')}, {cjson.decode('"x"')}, {cjson.decode('5')}, cjson.decode('null') == cjson.null, cjson.decode('[null]')[1] == cjson.null, cjson.decode('true')
---
return {cjson.decode('"\\u0041\\u00e9\\u20ac\\ud83d\\ude00\\n\\t\\"\\\\\\/\\b\\f\\r"')}, cjson.decode('"\\u0000"')
---
return {pcall(cjson.decode, '{')}, {pcall(cjson.decode, '[')}, {pcall(cjson.decode, '[1')}, {pcall(cjson.decode, '[1,')}, {pcall(cjson.decode, '[1,]')}, {pcall(cjson.decode, '{"a"')}, {pcall(cjson.decode, '{"a":')}, {pcall(cjson.decode, '{"a":1')}, {pcall(cjson.decode, '{"a" 1}')}, {pcall(cjson.decode, '{1:2}')}, {pcall(cjson.decode, '}')}, {pcall(cjson.decode, ']')}, {pcall(cjson.decode, ',')}, pcall(cjson.decode, ':')
---
return {pcall(cjson.decode, 'tru')}, {pcall(cjson.decode, 'True')}, {pcall(cjson.decode, "'x'")}, {pcall(cjson.decode, '1 1')}, {pcall(cjson.decode, '.5')}, {pcall(cjson.decode, '+5')}, {pcall(cjson.decode, '-x')}, {pcall(cjson.decode, '5.')}, {pcall(cjson.decode, '1e')}, {pcall(cjson.decode, '00')}, {pcall(cjson.decode, 'x')}, {pcall(cjson.decode, '  ')}, {pcall(cjson.decode, '"\\ud800\\u0041"')}, {pcall(cjson.decode, '"\\udc00"')}, pcall(cjson.decode, '"\\u12"')
---
return {pcall(cjson.decode, nil)}, {pcall(cjson.decode)}, {pcall(cjson.decode, {})}, {cjson.decode(5)}, pcall(cjson.decode, '1', 2)
---
return {cjson.decode('{"b":1,"a":2,"c":3,"aa":4,"bb":5,"cc":6,"10":7}')}, cjson.encode(cjson.decode('{"b":1,"a":2,"c":3,"aa":4,"bb":5,"cc":6,"10":7}'))
---
return {cjson.encode(cjson.decode('{"a":{},"b":[],"c":[[]],"d":[{}]}'))}, cjson.encode(cjson.decode('[1.0,1e2,0.1,123456789012,1e20]'))
---
local c = cjson.new() c.encode_sparse_array(true) local d = cjson.new() d.encode_sparse_array(false, 0) return c.encode({[1] = 1, [100] = 2}), #d.encode({[1] = 1, [50] = 2}), c.encode_sparse_array(), d.encode_sparse_array(true, 3, 4)
---
local c = cjson.new() c.encode_number_precision(3) c.encode_max_depth(2) c.decode_max_depth(2) return c.encode(math.pi), c.encode({{1}}), pcall(c.encode, {{{1}}}), pcall(c.decode, '[[[1]]]'), c.decode('[[1]]')
---
local c = cjson.new() c.decode_invalid_numbers(false) return pcall(c.decode, 'nan'), pcall(c.decode, '0x1'), pcall(c.decode, '01'), pcall(c.decode, '-inf'), c.decode('0'), c.decode('0.5'), c.decode_invalid_numbers(), pcall(c.decode, 'inf')
---
local c = cjson.new() return c.encode_keep_buffer(false), c.encode_keep_buffer('on'), c.encode_invalid_numbers('on'), c.encode({1/0, -1/0}), c.encode_invalid_numbers(false), pcall(c.encode, 1/0), pcall(c.encode_keep_buffer, 5)
---
return {pcall(cjson.encode, {function() end})}, {pcall(cjson.encode, coroutine.create(function() end))}, {pcall(cjson.encode, {[{}] = 1})}, pcall(cjson.encode, {[1/0] = 1})
---
return cjson.encode({0.1, 1/3, 1e15, 1e14, 2^53, 1e-5, 100, -5, 1e21, 123456.789})
