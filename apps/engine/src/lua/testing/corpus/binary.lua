return {pcall(struct.pack,'i')}
---
return {pcall(struct.pack,'y',1)}
---
return {pcall(struct.pack,'i33',1)}
---
return {pcall(struct.pack,'!3i',1)}
---
return {struct.pack('>I2',258),struct.pack('<i4',-2),struct.pack('!bi',1,2),struct.pack('!8bd',1,2),struct.pack('c3','abcd'),struct.pack('s','ab'),struct.pack('c0','xyz'),struct.pack('f',1.5),struct.pack('i16',-1),struct.pack('>i16',5)}
---
return {pcall(struct.pack,'c5','ab')}
---
return {struct.unpack('>I2','\1\2')}
---
return {struct.unpack('bc0s','\3abcde\0')}
---
return {pcall(struct.unpack,'i','a')}
---
return {pcall(struct.unpack,'c0','a')}
---
return {pcall(struct.unpack,'s','a')}
---
return {pcall(struct.unpack,'b','a',0)}
---
return {pcall(struct.unpack,'b','a',-3)}
---
return {struct.unpack('i16B',('\255'):rep(17))}
---
return {struct.size('!ibd'),struct.size('bbd'),struct.size('!4bd'),struct.size('c5x l T'),pcall(struct.size,'s')}
---
return {pcall(struct.size,'c0')}
---
return {pcall(struct.size,'i99999999999')}
---
return {pcall(struct.size,'=i')}
---
return {bit.band(0xffffffff,-1),bit.bor(1,2,4),bit.bxor(5,1),bit.bnot(0),bit.lshift(1,31),bit.lshift(1,32),bit.rshift(-1,1),bit.arshift(-8,1),bit.rol(0x12345678,8),bit.ror(0x12345678,8),bit.bswap(0x12345678),bit.tohex(255),bit.tohex(-1,4),bit.tohex(-1,-4),bit.tobit(2^32+5),bit.tobit(1.5),bit.tobit(2.5),bit.tohex(1,20)}
---
return {pcall(bit.band)}
---
return {pcall(bit.band,'a')}
---
return {bit.band('3',1)}
---
return {struct.pack('<bBhHlLiI', -1, 255, -2, 65535, -3, 5, -4, 7)}, struct.pack('>bBhHlLiI', -1, 255, -2, 65535, -3, 5, -4, 7)
---
return {struct.pack('>d', math.pi)}, {struct.pack('<f', 0.1)}, {struct.pack('>i3', -5)}, {struct.pack('I1', 300)}, {struct.pack('b', 200)}, {struct.pack('i8', 2^53)}, {struct.pack('L', 2^63)}, {struct.pack('i4', 1.9)}, struct.pack('i4', '7')
---
return struct.unpack('<bBhHlLiI', struct.pack('<bBhHlLiI', -1, 255, -2, 65535, -3, 5, -4, 7))
---
return {struct.unpack('>d<f', struct.pack('>d<f', 1.25, 0.5))}, {struct.unpack('>i3', struct.pack('>i3', -5))}, {struct.unpack('>I3', '\255\255\255')}, struct.unpack('L', ('\255'):rep(8))
---
return {struct.pack('sbs', 'hi', 1, 'yo')}, {struct.unpack('sbs', 'hi\0\1yo\0')}, {struct.pack('Bc0', 3, 'abc')}, {struct.unpack('Bc0', '\3abcd')}, {struct.pack('c2xc1', 'ab', 'c')}, struct.unpack('c2xc1', 'ab\0c')
---
return {struct.pack('!4 b i4 !8 b d', 1, 2, 3, 4)}, {struct.size('!4 b i4 !8 b d')}, {struct.unpack('!4 b i4 !8 b d', struct.pack('!4 b i4 !8 b d', 1, 2, 3, 4))}, {struct.size('!2bi')}, struct.size('!16bd')
---
return {struct.unpack('b', 'abc', 2)}, {struct.unpack('c1', 'abc', 3)}, {pcall(struct.unpack, 'c1', 'abc', 4)}, {pcall(struct.unpack, 'i4', 'abc')}, {pcall(struct.unpack)}, {pcall(struct.pack)}, {pcall(struct.pack, 'i', 'x')}, {pcall(struct.pack, 's', {})}, {pcall(struct.pack, 'ii', 1)}, pcall(struct.pack, '!0i', 1)
---
return {struct.unpack('', 'abc')}, {struct.pack('')}, {struct.size('')}, {struct.size('i2 h H')}, pcall(struct.unpack, 'Bc0', '\9ab')
---
return {bit.tobit(0xffffffff)}, {bit.tobit(2^40 + 1)}, {bit.tobit(-1.5)}, {bit.tobit(0.5)}, {bit.tobit(1/0)}, {bit.bnot(5)}, {bit.band(12, 10, 8)}, {bit.bor(1, 2, 4)}, bit.bxor(7, 2)
---
return {bit.lshift(1, 5)}, {bit.lshift(1, 33)}, {bit.lshift(-1, 4)}, {bit.rshift(256, 4)}, {bit.rshift(-256, 4)}, {bit.arshift(-256, 4)}, {bit.rol(0x80000001, 1)}, {bit.ror(1, 1)}, {bit.rol(5, 0)}, {bit.ror(5, 32)}, {bit.bswap(1)}, bit.rshift(1, -1)
---
return {bit.tohex(0)}, {bit.tohex(-1)}, {bit.tohex(0xabcdef, 6)}, {bit.tohex(0xabcdef, -6)}, {bit.tohex(255, 2)}, {bit.tohex(255, 0)}, {bit.tohex(255, 100)}, {bit.tohex(255, -100)}, {bit.band(1)}, {pcall(bit.bnot)}, {pcall(bit.lshift, 1)}, {pcall(bit.band, {}, 1)}, bit.band('0xff', 15)
