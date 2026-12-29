/* Relevo Demo — rotinas de memória que o compilador pode pedir.
 * Código original deste projeto, licença MIT.
 * Compilado com -fno-builtin para que os ciclos não sejam trocados por
 * chamadas a estas mesmas funções. */
typedef unsigned int usize;
typedef unsigned char u8;

void* memcpy(void* dst, const void* src, usize n) {
	u8* d = (u8*) dst;
	const u8* s = (const u8*) src;
	while (n--) {
		*d++ = *s++;
	}
	return dst;
}

void* memmove(void* dst, const void* src, usize n) {
	u8* d = (u8*) dst;
	const u8* s = (const u8*) src;
	if (d < s) {
		while (n--) {
			*d++ = *s++;
		}
	} else {
		d += n;
		s += n;
		while (n--) {
			*--d = *--s;
		}
	}
	return dst;
}

void* memset(void* dst, int c, usize n) {
	u8* d = (u8*) dst;
	while (n--) {
		*d++ = (u8) c;
	}
	return dst;
}

void __aeabi_memcpy(void* dst, const void* src, usize n) {
	memcpy(dst, src, n);
}
void __aeabi_memcpy4(void* dst, const void* src, usize n) {
	memcpy(dst, src, n);
}
void __aeabi_memcpy8(void* dst, const void* src, usize n) {
	memcpy(dst, src, n);
}
void __aeabi_memmove(void* dst, const void* src, usize n) {
	memmove(dst, src, n);
}
void __aeabi_memmove4(void* dst, const void* src, usize n) {
	memmove(dst, src, n);
}
void __aeabi_memset(void* dst, usize n, int c) {
	memset(dst, c, n);
}
void __aeabi_memset4(void* dst, usize n, int c) {
	memset(dst, c, n);
}
void __aeabi_memset8(void* dst, usize n, int c) {
	memset(dst, c, n);
}
void __aeabi_memclr(void* dst, usize n) {
	memset(dst, 0, n);
}
void __aeabi_memclr4(void* dst, usize n) {
	memset(dst, 0, n);
}
void __aeabi_memclr8(void* dst, usize n) {
	memset(dst, 0, n);
}

/* Divisão inteira: o processador não tem instrução de divisão e o compilador
 * pode pedir estas rotinas mesmo quando o código só faz subtrações em ciclo. */
static unsigned udivmod(unsigned n, unsigned d, unsigned* rem) {
	unsigned q = 0;
	unsigned bit = 1;
	if (d == 0) {
		*rem = n;
		return 0;
	}
	while (d < n && !(d & 0x80000000u)) {
		d <<= 1;
		bit <<= 1;
	}
	while (bit) {
		if (n >= d) {
			n -= d;
			q |= bit;
		}
		d >>= 1;
		bit >>= 1;
	}
	*rem = n;
	return q;
}

unsigned __aeabi_uidiv(unsigned n, unsigned d) {
	unsigned rem;
	return udivmod(n, d, &rem);
}

/* Quociente em r0 e resto em r1: é assim que um inteiro de 64 bits é devolvido. */
unsigned long long __aeabi_uidivmod(unsigned n, unsigned d) {
	unsigned rem;
	unsigned q = udivmod(n, d, &rem);
	return ((unsigned long long) rem << 32) | q;
}

int __aeabi_idiv(int n, int d) {
	unsigned rem;
	unsigned q = udivmod(n < 0 ? 0u - (unsigned) n : (unsigned) n, d < 0 ? 0u - (unsigned) d : (unsigned) d, &rem);
	return ((n < 0) != (d < 0)) ? -(int) q : (int) q;
}

unsigned long long __aeabi_idivmod(int n, int d) {
	unsigned rem;
	unsigned q = udivmod(n < 0 ? 0u - (unsigned) n : (unsigned) n, d < 0 ? 0u - (unsigned) d : (unsigned) d, &rem);
	int sq = ((n < 0) != (d < 0)) ? -(int) q : (int) q;
	int sr = n < 0 ? -(int) rem : (int) rem;
	return ((unsigned long long) (unsigned) sr << 32) | (unsigned) sq;
}
