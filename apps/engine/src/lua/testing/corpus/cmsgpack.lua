return {pcall(cmsgpack.pack)}
---
return {pcall(cmsgpack.unpack,'\146\1')}
---
return {pcall(cmsgpack.unpack,'\193')}
---
return {pcall(cmsgpack.unpack,{})}
---
return {cmsgpack.unpack_one('\1\2\3')}
---
return {cmsgpack.unpack_one('\1\2\3',1)}
---
return {cmsgpack.unpack_one('\1',0)}
---
return {cmsgpack.unpack_limit('\1\2\3',2)}
---
return {cmsgpack.unpack_limit('\1\2\3',2,2)}
---
return {pcall(cmsgpack.unpack_limit,'\1\2\3',-1)}
---
return {pcall(cmsgpack.unpack_one,'\1',5)}
---
return {pcall(cmsgpack.unpack_one,'\1',-5)}
---
return {pcall(cmsgpack.unpack,'')}
---
return {pcall(cmsgpack.unpack_one,'')}
---
local t={} local c=t for i=1,20 do c[1]={} c=c[1] end return {cmsgpack.pack(t)}
---
return {cmsgpack.pack({1,2,nil,4}),cmsgpack.pack({[1.5]=2}),cmsgpack.pack({[-1]=2})}
---
return cmsgpack.pack(0, 127, 128, 255, 256, 65535, 65536, 4294967295, 4294967296, -1, -32, -33, -128, -129, -32768, -32769, -2147483648, -2147483649)
---
return cmsgpack.pack(1.5, 0.1, -0.5, 1e300, 3.4e38, 1/0, 0/0, -0)
---
return {cmsgpack.pack('', ('x'):rep(31), ('x'):rep(32), ('x'):rep(255))}, #cmsgpack.pack(('x'):rep(256)), cmsgpack.pack(('x'):rep(65536)):sub(1, 6)
---
return cmsgpack.pack({1, 2, 3}, {a = 1, b = 2}, {}, {1, x = 2}, {[1] = 1, [3] = 3}, {{}}, {a = {b = {c = 1}}})
---
local t = {} for i = 1, 20 do t[i] = i end local u = {} for i = 1, 20 do u['k' .. i] = i end return cmsgpack.pack(t), cmsgpack.pack(u), cmsgpack.unpack(cmsgpack.pack(u))
---
return {cmsgpack.unpack(cmsgpack.pack(1, -5, 1.5, 'x', true, false, nil, {1, {2}}, {a = 1}))}, cmsgpack.unpack(cmsgpack.pack(2^53, -2^53, 2^40, 70000, -70000, 200, -200))
---
return {pcall(cmsgpack.unpack, '\217')}, {pcall(cmsgpack.unpack, '\163ab')}, {pcall(cmsgpack.unpack, '\196\1a')}, {pcall(cmsgpack.unpack, '\129\1')}, {pcall(cmsgpack.unpack, '\203\0')}, {pcall(cmsgpack.unpack)}, pcall(cmsgpack.unpack, 5)
---
local s = cmsgpack.pack('a', 'b', 'c') local o, v = 0 local r = {} while o ~= -1 do o, v = cmsgpack.unpack_one(s, o) r[#r + 1] = v end return r, cmsgpack.unpack_limit(s, 2), cmsgpack.unpack_limit(s, 0, 2), cmsgpack.unpack_limit(s, 0)
---
return pcall(cmsgpack.unpack, '\129\192\1')
---
return pcall(cmsgpack.unpack, ('\145'):rep(50) .. '\1')
