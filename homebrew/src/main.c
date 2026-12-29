/* Relevo Demo — pequeno passeio de vista de cima para exercitar o Relevo.
 *
 * Código original deste projeto, licença MIT. Sem SDK nem bibliotecas de
 * terceiros: só C autónomo, um arranque em assembly e os dados gerados por
 * gen-assets.ts.
 *
 * O que o jogo usa de propósito, para o renderizador ter o que reconstruir:
 *   BG2 (prioridade 3)  chão: relva, água animada, pedra, madeira, relevo
 *   BG3 (prioridade 2)  objetos recortados: troncos, pedras, cercas, corrimões
 *   BG1 (prioridade 1)  copas das árvores, por cima dos sprites
 *   BG0 (prioridade 0)  texto e menus
 *   OBJ (prioridade 2)  jogador, personagem, gemas com rotação, borboletas
 *   OBJ (prioridade 0)  cursor do menu de pausa
 *   Modo 3              ecrã "Sobre", que nenhum perfil reconhece
 *   SRAM                save do cartucho
 */
#include "gba.h"
#include "../build/assets.h"

enum { ST_TITLE, ST_ABOUT, ST_PLAY, ST_PAUSE, ST_DIALOG };
enum { DIR_DOWN, DIR_UP, DIR_LEFT, DIR_RIGHT };

#define WORLD_PX (MAP_W * 8)
#define SB_HUD 28
#define SB_MID 16
#define SB_OVER 20
#define SB_GROUND 24
#define SB_TITLE 29

#define OAM_HIDE 0x0200
#define SPR_CURSOR 0
#define SPR_PLAYER 1
#define SPR_NPC 2
#define SPR_GEM 3
#define SPR_BUTTERFLY (SPR_GEM + N_GEMS)
#define SPR_COUNT (SPR_BUTTERFLY + N_BUTTERFLIES)

static u16 oam_shadow[128 * 4];
static int state;
static u32 frame;
static int px, py;
static int cam_x, cam_y;
static int dir, walk_frame, walk_timer;
static u32 steps;
static int step_acc;
static u32 gems;
static u16 keys, keys_prev;
static int fade;
static int menu_sel;
static int has_save;
static int title_scroll;
static int all_shown;

#define PRESSED(k) ((keys & (k)) && !(keys_prev & (k)))

/* ------------------------------------------------------------------ vídeo */

static void copy32(volatile u16* dst, const u32* src, int words) {
	volatile u32* d = (volatile u32*) dst;
	while (words--) {
		*d++ = *src++;
	}
}

static void hud_clear(void) {
	volatile u16* map = SCREENBLOCK(SB_HUD);
	for (int i = 0; i < 32 * 32; ++i) {
		map[i] = 0;
	}
}

static void hud_text(int x, int y, const u8* s) {
	volatile u16* map = SCREENBLOCK(SB_HUD) + y * 32 + x;
	while (*s != 0xFF) {
		*map++ = *s++ | 0x1000;
	}
}

static void hud_number(int x, int y, u32 value, int digits) {
	static const u16 pow10[4] = { 1, 10, 100, 1000 };
	volatile u16* map = SCREENBLOCK(SB_HUD) + y * 32 + x;
	for (int d = digits - 1; d >= 0; --d) {
		int n = 0;
		while (value >= pow10[d]) {
			value -= pow10[d];
			++n;
		}
		*map++ = (GLYPH_0 + n) | 0x1000;
	}
}

static void hud_box(int x0, int y0, int w, int h) {
	volatile u16* map = SCREENBLOCK(SB_HUD);
	for (int y = 0; y < h; ++y) {
		for (int x = 0; x < w; ++x) {
			int t = GLYPH_FILL;
			if (y == 0) {
				t = x == 0 ? BOX_TL : x == w - 1 ? BOX_TR : BOX_T;
			} else if (y == h - 1) {
				t = x == 0 ? BOX_BL : x == w - 1 ? BOX_BR : BOX_B;
			} else if (x == 0) {
				t = BOX_L;
			} else if (x == w - 1) {
				t = BOX_R;
			}
			map[(y0 + y) * 32 + x0 + x] = t | 0x1000;
		}
	}
}

static void hud_status(void) {
	volatile u16* map = SCREENBLOCK(SB_HUD);
	for (int x = 0; x < 30; ++x) {
		map[x] = GLYPH_FILL | 0x1000;
	}
	hud_text(1, 0, TXT_HUD_STEPS);
	hud_number(8, 0, steps, 4);
	hud_text(19, 0, TXT_HUD_GEMS);
	int n = 0;
	for (int i = 0; i < N_GEMS; ++i) {
		n += (gems >> i) & 1;
	}
	hud_number(25, 0, n, 1);
	map[26] = GLYPH_SLASH | 0x1000;
	hud_number(27, 0, N_GEMS, 1);
}

static void oam_hide_all(void) {
	for (int i = 0; i < 128; ++i) {
		oam_shadow[i * 4] = OAM_HIDE;
	}
}

static void oam_flush(void) {
	volatile u16* oam = MEM_OAM;
	for (int i = 0; i < 128 * 4; ++i) {
		oam[i] = oam_shadow[i];
	}
}

static void set_sprite(int slot, int x, int y, int size16, int tile, int prio, int bank, int flags0, int flags1) {
	int limit = size16 ? 16 : 8;
	u16* o = &oam_shadow[slot * 4];
	if (x <= -limit || y <= -limit || x >= 240 || y >= 160) {
		o[0] = OAM_HIDE;
		return;
	}
	o[0] = (y & 0xFF) | flags0;
	o[1] = (x & 0x1FF) | (size16 ? 0x4000 : 0) | flags1;
	o[2] = tile | (prio << 10) | (bank << 12);
}

static void video_load(void) {
	REG_DISPCNT = DCNT_BLANK;
	for (int i = 0; i < 48; ++i) {
		MEM_PAL_BG[i] = PAL_BG[i];
	}
	for (int i = 0; i < 80; ++i) {
		MEM_PAL_OBJ[i] = PAL_OBJ[i];
	}
	copy32(CHARBLOCK(0), TILES_WORLD, N_WORLD_TILES * 8);
	copy32(CHARBLOCK(1), TILES_FONT, N_FONT_TILES * 8);
	copy32(MEM_VRAM_OBJ, TILES_OBJ, N_OBJ_TILES * 8);

	/* Mapas de 64x64 repartidos por quatro blocos de 32x32. */
	for (int y = 0; y < MAP_H; ++y) {
		for (int x = 0; x < MAP_W; ++x) {
			int block = (x >> 5) + ((y >> 5) << 1);
			int cell = (x & 31) + ((y & 31) << 5);
			SCREENBLOCK(SB_GROUND + block)[cell] = MAP_GROUND[y * MAP_W + x];
			SCREENBLOCK(SB_MID + block)[cell] = MAP_MID[y * MAP_W + x];
			SCREENBLOCK(SB_OVER + block)[cell] = MAP_OVER[y * MAP_W + x];
		}
	}
	for (int i = 0; i < 32 * 32; ++i) {
		SCREENBLOCK(SB_TITLE)[i] = T_TITLE_BG;
	}

	REG_BG0CNT = BGCNT(0, 1, SB_HUD, 0);
	REG_BG1CNT = BGCNT(1, 0, SB_OVER, 3);
	REG_BG2CNT = BGCNT(3, 0, SB_GROUND, 3);
	REG_BG3CNT = BGCNT(3, 0, SB_TITLE, 0);
	REG_BG0HOFS = 0;
	REG_BG0VOFS = 0;
}

/* -------------------------------------------------------------------- som */

static void beep(int freq) {
	REG_SOUNDCNT_X = 0x0080;
	REG_SOUNDCNT_L = 0x1177;
	REG_SOUNDCNT_H = 0x0002;
	REG_SOUND1CNT_L = 0x0000;
	REG_SOUND1CNT_H = 0xF280;
	REG_SOUND1CNT_X = 0x8000 | (freq & 0x7FF);
}

/* ------------------------------------------------------------------- save */

#define SAVE_SIZE 14

static void save_pack(u8* b) {
	b[0] = 'R';
	b[1] = 'L';
	b[2] = 'V';
	b[3] = '1';
	b[4] = steps & 0xFF;
	b[5] = (steps >> 8) & 0xFF;
	b[6] = (steps >> 16) & 0xFF;
	b[7] = (steps >> 24) & 0xFF;
	b[8] = gems & 0xFF;
	b[9] = px & 0xFF;
	b[10] = (px >> 8) & 0xFF;
	b[11] = py & 0xFF;
	b[12] = (py >> 8) & 0xFF;
	u8 sum = 0xA5;
	for (int i = 0; i < SAVE_SIZE - 1; ++i) {
		sum += b[i];
	}
	b[13] = sum;
}

static void save_write(void) {
	u8 b[SAVE_SIZE];
	save_pack(b);
	for (int i = 0; i < SAVE_SIZE; ++i) {
		MEM_SRAM[i] = b[i];
	}
	has_save = 1;
}

static int save_read(int apply) {
	u8 b[SAVE_SIZE];
	for (int i = 0; i < SAVE_SIZE; ++i) {
		b[i] = MEM_SRAM[i];
	}
	u8 sum = 0xA5;
	for (int i = 0; i < SAVE_SIZE - 1; ++i) {
		sum += b[i];
	}
	if (b[0] != 'R' || b[1] != 'L' || b[2] != 'V' || b[3] != '1' || b[13] != sum) {
		return 0;
	}
	if (apply) {
		steps = b[4] | (b[5] << 8) | (b[6] << 16) | ((u32) b[7] << 24);
		gems = b[8];
		px = b[9] | (b[10] << 8);
		py = b[11] | (b[12] << 8);
	}
	return 1;
}

/* ------------------------------------------------------------------ mundo */

static int solid_at(int wx, int wy) {
	if (wx < 0 || wy < 0 || wx >= WORLD_PX || wy >= WORLD_PX) {
		return 1;
	}
	int tx = wx >> 3;
	int ty = wy >> 3;
	int i = ty * MAP_W + tx;
	return (COLLISION[i >> 3] >> (i & 7)) & 1;
}

static int blocked(int x, int y) {
	return solid_at(x + 4, y + 10) || solid_at(x + 11, y + 10) || solid_at(x + 4, y + 15) || solid_at(x + 11, y + 15);
}

static void camera_update(void) {
	cam_x = px + 8 - 120;
	cam_y = py + 8 - 80;
	if (cam_x < 0) {
		cam_x = 0;
	}
	if (cam_y < 0) {
		cam_y = 0;
	}
	if (cam_x > WORLD_PX - 240) {
		cam_x = WORLD_PX - 240;
	}
	if (cam_y > WORLD_PX - 160) {
		cam_y = WORLD_PX - 160;
	}
}

static void water_animate(void) {
	if ((frame & 15) == 0) {
		int f = (frame >> 4) & 3;
		copy32(CHARBLOCK(0) + T_WATER_A * 16, &WATER_FRAMES[f * 16], 16);
	}
}

static void sprites_world(void) {
	/* jogador */
	int base = dir == DIR_DOWN ? 0 : dir == DIR_UP ? 2 : 4;
	int tile = OBJ_PLAYER + (base + walk_frame) * 4;
	set_sprite(SPR_PLAYER, px - cam_x, py - cam_y, 1, tile, 2, 0, 0, dir == DIR_LEFT ? 0x1000 : 0);

	/* personagem parada, a mexer os pés de vez em quando */
	int idle = (frame >> 5) & 1;
	set_sprite(SPR_NPC, NPC_TX * 8 - 4 - cam_x, NPC_TY * 8 - 8 - cam_y, 1, OBJ_PLAYER + idle * 4, 2, 1, 0, 0);

	/* gemas: sprites com rotação e escala (grupo de parâmetros 0) */
	int a = (frame * 3) & 255;
	int s = SIN_LUT[a];
	int c = SIN_LUT[(a + 64) & 255];
	int k = 256 + (SIN_LUT[(frame * 5) & 255] >> 3);
	oam_shadow[0 * 4 + 3] = (c * k) >> 8;
	oam_shadow[1 * 4 + 3] = (s * k) >> 8;
	oam_shadow[2 * 4 + 3] = (-s * k) >> 8;
	oam_shadow[3 * 4 + 3] = (c * k) >> 8;
	for (int i = 0; i < N_GEMS; ++i) {
		if ((gems >> i) & 1) {
			oam_shadow[(SPR_GEM + i) * 4] = OAM_HIDE;
			continue;
		}
		set_sprite(SPR_GEM + i, GEM_TX[i] * 8 - 4 - cam_x, GEM_TY[i] * 8 - 8 - cam_y, 1, OBJ_GEM, 2, 2, 0x0100, 0);
	}

	/* borboletas */
	for (int i = 0; i < N_BUTTERFLIES; ++i) {
		int t = frame + i * 90;
		int bx = BUTTERFLY_X[i] + ((SIN_LUT[(t * 2) & 255] * 28) >> 8);
		int by = BUTTERFLY_Y[i] + ((SIN_LUT[(t * 3 + 64) & 255] * 18) >> 8);
		set_sprite(SPR_BUTTERFLY + i, bx - cam_x, by - cam_y, 0, OBJ_BUTTERFLY + ((t >> 3) & 1), 2, 3, 0, 0);
	}
}

static void dialog_open(const u8* line1, const u8* line2) {
	hud_box(1, 14, 28, 5);
	hud_text(2, 15, line1);
	hud_text(2, 17, line2);
	state = ST_DIALOG;
}

static void dialog_close(void) {
	volatile u16* map = SCREENBLOCK(SB_HUD);
	for (int y = 14; y < 19; ++y) {
		for (int x = 0; x < 30; ++x) {
			map[y * 32 + x] = 0;
		}
	}
	state = ST_PLAY;
}

static void pause_draw(void) {
	hud_box(8, 5, 14, 9);
	hud_text(12, 6, TXT_PAUSE);
	hud_text(11, 8, TXT_P_CONT);
	hud_text(11, 10, TXT_P_SAVE);
	hud_text(11, 12, TXT_P_QUIT);
}

static void pause_close(void) {
	volatile u16* map = SCREENBLOCK(SB_HUD);
	for (int y = 5; y < 16; ++y) {
		for (int x = 0; x < 30; ++x) {
			map[y * 32 + x] = 0;
		}
	}
	oam_shadow[SPR_CURSOR * 4] = OAM_HIDE;
	state = ST_PLAY;
}

/* ----------------------------------------------------------------- estados */

static void enter_title(void) {
	state = ST_TITLE;
	menu_sel = 0;
	has_save = save_read(0);
	oam_hide_all();
	hud_clear();
	hud_box(3, 3, 24, 5);
	hud_text(9, 4, TXT_TITLE);
	hud_text(5, 6, TXT_SUBTITLE);
	hud_text(11, 10, TXT_M_NEW);
	if (has_save) {
		hud_text(11, 12, TXT_M_CONT);
	}
	hud_text(11, 14, TXT_M_ABOUT);
	hud_text(6, 18, TXT_HINT);
	REG_BLDCNT = 0;
	REG_BLDY = 0;
	REG_BG3CNT = BGCNT(3, 0, SB_TITLE, 0);
	REG_DISPCNT = DCNT_MODE0 | DCNT_OBJ_1D | DCNT_BG0 | DCNT_BG3;
}

static void enter_play(int from_save) {
	if (from_save && save_read(1)) {
		/* posição, passos e gemas vêm do save */
	} else {
		px = START_X;
		py = START_Y;
		steps = 0;
		gems = 0;
	}
	dir = DIR_DOWN;
	walk_frame = 0;
	walk_timer = 0;
	step_acc = 0;
	all_shown = gems == (1u << N_GEMS) - 1;
	state = ST_PLAY;
	oam_hide_all();
	hud_clear();
	hud_status();
	camera_update();
	sprites_world();
	fade = 16;
	REG_BLDCNT = 0x00FF;
	REG_BLDY = 16;
	REG_BG1HOFS = cam_x;
	REG_BG1VOFS = cam_y;
	REG_BG2HOFS = cam_x;
	REG_BG2VOFS = cam_y;
	REG_BG3HOFS = cam_x;
	REG_BG3VOFS = cam_y;
	REG_BG3CNT = BGCNT(2, 0, SB_MID, 3);
	REG_DISPCNT = DCNT_MODE0 | DCNT_OBJ_1D | DCNT_BG0 | DCNT_BG1 | DCNT_BG2 | DCNT_BG3 | DCNT_OBJ;
}

static void m3_text(int x, int y, const u8* s, u16 color, int scale) {
	volatile u16* fb = MEM_VRAM;
	while (*s != 0xFF) {
		const u32* rows = &TILES_FONT[*s++ * 8];
		for (int ty = 0; ty < 8; ++ty) {
			u32 row = rows[ty];
			for (int tx = 0; tx < 8; ++tx) {
				if (((row >> (tx * 4)) & 15) != 1) {
					continue;
				}
				for (int sy = 0; sy < scale; ++sy) {
					for (int sx = 0; sx < scale; ++sx) {
						fb[(y + ty * scale + sy) * 240 + x + tx * scale + sx] = color;
					}
				}
			}
		}
		x += 8 * scale;
	}
}

static void enter_about(void) {
	state = ST_ABOUT;
	REG_DISPCNT = DCNT_BLANK;
	volatile u16* fb = MEM_VRAM;
	for (int y = 0; y < 160; ++y) {
		int r = 2 + (y >> 4);
		int g = 5 + (y >> 3);
		int b = 12 + (y >> 4);
		for (int x = 0; x < 240; ++x) {
			int stripe = ((x + y) & 31) < 2 ? 2 : 0;
			fb[y * 240 + x] = (r + stripe) | ((g + stripe) << 5) | ((b + stripe) << 10);
		}
	}
	m3_text(32, 24, TXT_ABOUT1, 0x7FFF, 2);
	m3_text(28, 68, TXT_ABOUT2, 0x7FFF, 1);
	m3_text(76, 88, TXT_ABOUT3, 0x03FF, 1);
	m3_text(84, 132, TXT_ABOUT4, 0x7FFF, 1);
	REG_DISPCNT = DCNT_MODE3 | DCNT_BG2;
}

static void leave_about(void) {
	/* O modo 3 escreveu por cima dos tiles e mapas: repõe tudo. */
	video_load();
	enter_title();
}

static void update_title(void) {
	++title_scroll;
	REG_BG3HOFS = title_scroll >> 2;
	REG_BG3VOFS = title_scroll >> 3;

	int count = has_save ? 3 : 2;
	if (PRESSED(KEY_DOWN)) {
		menu_sel = menu_sel + 1 >= count ? 0 : menu_sel + 1;
	}
	if (PRESSED(KEY_UP)) {
		menu_sel = menu_sel == 0 ? count - 1 : menu_sel - 1;
	}
	/* linhas do menu: novo, [continuar], sobre */
	int rows[3];
	rows[0] = 10;
	rows[1] = has_save ? 12 : 14;
	rows[2] = 14;
	volatile u16* map = SCREENBLOCK(SB_HUD);
	map[10 * 32 + 9] = 0;
	map[12 * 32 + 9] = 0;
	map[14 * 32 + 9] = 0;
	map[rows[menu_sel] * 32 + 9] = TXT_CURSOR[0] | 0x1000;

	if (PRESSED(KEY_A) || PRESSED(KEY_START)) {
		int choice = menu_sel;
		if (!has_save && choice == 1) {
			choice = 2;
		}
		if (choice == 0) {
			enter_play(0);
		} else if (choice == 1) {
			enter_play(1);
		} else {
			enter_about();
		}
	}
}

static void update_play(void) {
	if (fade > 0) {
		--fade;
		REG_BLDY = fade;
		if (fade == 0) {
			REG_BLDCNT = 0;
		}
	}

	int dx = 0;
	int dy = 0;
	if (keys & KEY_LEFT) {
		dx = -1;
		dir = DIR_LEFT;
	} else if (keys & KEY_RIGHT) {
		dx = 1;
		dir = DIR_RIGHT;
	}
	if (keys & KEY_UP) {
		dy = -1;
		dir = DIR_UP;
	} else if (keys & KEY_DOWN) {
		dy = 1;
		dir = DIR_DOWN;
	}

	int moved = 0;
	if (dx && !blocked(px + dx, py)) {
		px += dx;
		moved = 1;
	}
	if (dy && !blocked(px, py + dy)) {
		py += dy;
		moved = 1;
	}
	if (moved) {
		if (++walk_timer >= 8) {
			walk_timer = 0;
			walk_frame ^= 1;
		}
		if (++step_acc >= 8) {
			step_acc = 0;
			if (steps < 9999) {
				++steps;
			}
			hud_number(8, 0, steps, 4);
		}
	} else {
		walk_frame = 0;
		walk_timer = 0;
	}

	/* gemas */
	int fx = px + 8;
	int fy = py + 13;
	for (int i = 0; i < N_GEMS; ++i) {
		if ((gems >> i) & 1) {
			continue;
		}
		int gx = GEM_TX[i] * 8 + 4;
		int gy = GEM_TY[i] * 8 + 4;
		int ddx = fx - gx;
		int ddy = fy - gy;
		if (ddx > -9 && ddx < 9 && ddy > -9 && ddy < 9) {
			gems |= 1u << i;
			beep(1750 + i * 40);
			hud_status();
			save_write();
		}
	}

	camera_update();
	water_animate();
	sprites_world();

	if (!all_shown && gems == (1u << N_GEMS) - 1) {
		all_shown = 1;
		dialog_open(TXT_ALL1, TXT_ALL2);
		return;
	}

	if (PRESSED(KEY_A)) {
		int tx = fx;
		int ty = fy;
		if (dir == DIR_LEFT) {
			tx -= 12;
		} else if (dir == DIR_RIGHT) {
			tx += 12;
		} else if (dir == DIR_UP) {
			ty -= 12;
		} else {
			ty += 10;
		}
		tx >>= 3;
		ty >>= 3;
		if (tx >= NPC_TX - 1 && tx <= NPC_TX + 1 && ty >= NPC_TY - 1 && ty <= NPC_TY + 1) {
			dialog_open(TXT_NPC1, TXT_NPC2);
		} else if (tx >= SIGN_TX - 1 && tx <= SIGN_TX + 1 && ty >= SIGN_TY - 1 && ty <= SIGN_TY + 1) {
			dialog_open(TXT_SIGN1, TXT_SIGN2);
		}
	} else if (PRESSED(KEY_START)) {
		state = ST_PAUSE;
		menu_sel = 0;
		pause_draw();
	}
}

static void update_pause(void) {
	water_animate();
	if (PRESSED(KEY_DOWN)) {
		menu_sel = menu_sel == 2 ? 0 : menu_sel + 1;
	}
	if (PRESSED(KEY_UP)) {
		menu_sel = menu_sel == 0 ? 2 : menu_sel - 1;
	}
	set_sprite(SPR_CURSOR, 76, 64 + menu_sel * 16, 0, OBJ_CURSOR, 0, 4, 0, 0);

	if (PRESSED(KEY_START) || PRESSED(KEY_B)) {
		pause_close();
		return;
	}
	if (PRESSED(KEY_A)) {
		if (menu_sel == 0) {
			pause_close();
		} else if (menu_sel == 1) {
			save_write();
			beep(1900);
			pause_close();
			hud_box(6, 14, 18, 3);
			hud_text(8, 15, TXT_SAVED);
			state = ST_DIALOG;
		} else {
			enter_title();
		}
	}
}

int main(void) {
	video_load();
	REG_DISPSTAT = 0x0008;
	REG_IE = 0x0001;
	REG_IME = 1;
	enter_title();

	for (;;) {
		vblank_wait();
		oam_flush();
		if (state != ST_TITLE && state != ST_ABOUT) {
			REG_BG1HOFS = cam_x;
			REG_BG1VOFS = cam_y;
			REG_BG2HOFS = cam_x;
			REG_BG2VOFS = cam_y;
			REG_BG3HOFS = cam_x;
			REG_BG3VOFS = cam_y;
		}

		keys_prev = keys;
		keys = ~REG_KEYINPUT & 0x03FF;
		++frame;

		switch (state) {
		case ST_TITLE:
			update_title();
			break;
		case ST_ABOUT:
			if (PRESSED(KEY_B) || PRESSED(KEY_A) || PRESSED(KEY_START)) {
				leave_about();
			}
			break;
		case ST_PLAY:
			update_play();
			break;
		case ST_PAUSE:
			update_pause();
			break;
		case ST_DIALOG:
			water_animate();
			sprites_world();
			if (PRESSED(KEY_A) || PRESSED(KEY_B)) {
				dialog_close();
			}
			break;
		}
	}
}
