/* Relevo Demo — definições mínimas de hardware (endereços de registos).
 * Código original deste projeto, licença MIT. Não usa nenhum SDK de terceiros. */
#ifndef RELEVO_GBA_H
#define RELEVO_GBA_H

typedef unsigned char u8;
typedef unsigned short u16;
typedef unsigned int u32;
typedef signed char s8;
typedef signed short s16;
typedef signed int s32;

#define REG16(a) (*(volatile u16*) (a))
#define REG32(a) (*(volatile u32*) (a))

#define REG_DISPCNT REG16(0x04000000)
#define REG_DISPSTAT REG16(0x04000004)
#define REG_VCOUNT REG16(0x04000006)
#define REG_BG0CNT REG16(0x04000008)
#define REG_BG1CNT REG16(0x0400000A)
#define REG_BG2CNT REG16(0x0400000C)
#define REG_BG3CNT REG16(0x0400000E)
#define REG_BG0HOFS REG16(0x04000010)
#define REG_BG0VOFS REG16(0x04000012)
#define REG_BG1HOFS REG16(0x04000014)
#define REG_BG1VOFS REG16(0x04000016)
#define REG_BG2HOFS REG16(0x04000018)
#define REG_BG2VOFS REG16(0x0400001A)
#define REG_BG3HOFS REG16(0x0400001C)
#define REG_BG3VOFS REG16(0x0400001E)
#define REG_BLDCNT REG16(0x04000050)
#define REG_BLDALPHA REG16(0x04000052)
#define REG_BLDY REG16(0x04000054)

#define REG_SOUND1CNT_L REG16(0x04000060)
#define REG_SOUND1CNT_H REG16(0x04000062)
#define REG_SOUND1CNT_X REG16(0x04000064)
#define REG_SOUNDCNT_L REG16(0x04000080)
#define REG_SOUNDCNT_H REG16(0x04000082)
#define REG_SOUNDCNT_X REG16(0x04000084)

#define REG_KEYINPUT REG16(0x04000130)
#define REG_IE REG16(0x04000200)
#define REG_IF REG16(0x04000202)
#define REG_IME REG16(0x04000208)

#define DCNT_MODE0 0x0000
#define DCNT_MODE3 0x0003
#define DCNT_OBJ_1D 0x0040
#define DCNT_BLANK 0x0080
#define DCNT_BG0 0x0100
#define DCNT_BG1 0x0200
#define DCNT_BG2 0x0400
#define DCNT_BG3 0x0800
#define DCNT_OBJ 0x1000

#define KEY_A 0x0001
#define KEY_B 0x0002
#define KEY_SELECT 0x0004
#define KEY_START 0x0008
#define KEY_RIGHT 0x0010
#define KEY_LEFT 0x0020
#define KEY_UP 0x0040
#define KEY_DOWN 0x0080
#define KEY_R 0x0100
#define KEY_L 0x0200

#define MEM_PAL_BG ((volatile u16*) 0x05000000)
#define MEM_PAL_OBJ ((volatile u16*) 0x05000200)
#define MEM_VRAM ((volatile u16*) 0x06000000)
#define MEM_VRAM_OBJ ((volatile u16*) 0x06010000)
#define MEM_OAM ((volatile u16*) 0x07000000)
#define MEM_SRAM ((volatile u8*) 0x0E000000)

#define CHARBLOCK(n) ((volatile u16*) (0x06000000 + (n) * 0x4000))
#define SCREENBLOCK(n) ((volatile u16*) (0x06000000 + (n) * 0x800))

#define BGCNT(prio, charBlock, screenBlock, size) ((prio) | ((charBlock) << 2) | ((screenBlock) << 8) | ((size) << 14))

static inline void vblank_wait(void) {
	__asm__ volatile("swi 5" ::: "r0", "r1", "r2", "r3", "memory");
}

#endif
