/* Relevo Vila — uma vila, uma estrada e uma sala para testar a vista em voxels.
 * Código original deste projeto, licença MIT. */
#include "vila.h"
#include "assets.h"

#define OFFSET 7
#define TILEMAP(n) ((u16*) (0x0203C000 + (n) * 0x800))
#define gBackupData ((u16*) 0x02010000)
#define UNDEFINED 0x3FF

enum { DOWN = 1, UP, LEFT, RIGHT };
enum { TOWN, ROUTE, ROOM, LAB };

/* ------------------------------------------------------------------ mapas */

static const struct MapConnection TownNorth[] = {{2, 0, 0, ROUTE}};
static const struct MapConnection RouteSouth[] = {{1, 0, 0, TOWN}};
static const struct MapConnections TownConnections = {1, TownNorth};
static const struct MapConnections RouteConnections = {1, RouteSouth};
static const struct MapHeader HeaderTown = {&LayoutTown, 0, 0, &TownConnections, 0, 1, 0, 0, 2, 1, {0}};
static const struct MapHeader HeaderRoute = {&LayoutRoute, 0, 0, &RouteConnections, 0, 2, 0, 0, 2, 3, {0}};
static const struct MapHeader HeaderRoom = {&LayoutRoom, 0, 0, 0, 0, 3, 0, 0, 0, 8, {0}};
static const struct MapHeader HeaderLab = {&LayoutLab, 0, 0, 0, 0, 4, 0, 0, 0, 8, {0}};
/* não há porta para aqui: serve a verificação dos mapas */
static const struct MapHeader HeaderOffice = {&LayoutOffice, 0, 0, 0, 0, 5, 0, 0, 0, 8, {0}};
static const struct MapHeader* const Group0[] = {&HeaderTown, &HeaderRoute, &HeaderRoom, &HeaderLab, &HeaderOffice};
const struct MapHeader* const* const MapGroups[] = {Group0};

struct Npc {
	u8 map;
	u8 x, y;
	u8 graphics; /* paleta de personagem; 3 = arca, 4 = bola */
	u8 facing;
	u8 wanders;
	const u8* text;
};
static const struct Npc Npcs[] = {
	{TOWN, 15, 16, 1, DOWN, 1, TextFriend},
	{TOWN, 23, 12, 2, DOWN, 0, TextElder},
	{TOWN, 32, 24, 3, DOWN, 0, TextChest},
	{ROUTE, 21, 15, 2, LEFT, 0, TextElder},
	{ROOM, 8, 5, 1, DOWN, 0, TextRoom},
	{LAB, 7, 6, 2, DOWN, 0, TextLab},
	{LAB, 9, 5, 4, DOWN, 0, TextBall},
	{LAB, 10, 5, 4, DOWN, 0, TextBall},
	{LAB, 11, 5, 4, DOWN, 0, TextBall},
};
#define N_NPCS (sizeof(Npcs) / sizeof(Npcs[0]))
#define MAX_OBJECTS 6

static struct {
	u16 keys, pressed;
	u16 total; /* quadros */
	s16 totalX, totalY; /* deslocamento acumulado da câmara */
	u8 current; /* mapa */
	u8 step; /* píxeis que faltam no passo do jogador */
	u8 speed;
	s8 dx, dy;
	u8 jump; /* quadros de salto que faltam */
	u8 fade; /* 0 = imagem inteira, 16 = preto */
	s8 fadeStep;
	u8 scene, tick; /* passagem por uma porta: que parte, e há quantos quadros */
	u8 doorX, doorY; /* célula da porta, em coordenadas da cópia */
	u8 surf; /* 1 = a saltar para a montada, 2 = em cima dela */
	u8 load; /* quadros de carregamento que faltam: ecrã preto e outra rotina ativa */
	u8 warpTo, warpX, warpY;
	u8 homeX, homeY;
	u8 box; /* caixa de texto aberta */
	u8 help;
	u8 foot;
	u8 objects;
	const struct Npc* npc[MAX_OBJECTS];
	u8 npcStep[MAX_OBJECTS];
	u32 seed;
} g;

static void dma(const void* src, volatile void* dst, u32 bytes) {
	REG32(0x040000D4) = (u32) src;
	REG32(0x040000D8) = (u32) dst;
	REG32(0x040000DC) = (bytes >> 2) | 0x84000000;
}
static void lz77_vram(const void* src, volatile void* dst) {
	register const void* r0 __asm__("r0") = src;
	register volatile void* r1 __asm__("r1") = dst;
#ifdef __thumb__
	__asm__ volatile("swi 0x12" : "+r"(r0), "+r"(r1)::"r2", "r3", "memory");
#else
	__asm__ volatile("swi 0x120000" : "+r"(r0), "+r"(r1)::"r2", "r3", "memory");
#endif
}

static const struct MapHeader* header_of(int map) {
	return MapGroups[0][map];
}

/* Bloco em coordenadas da cópia (com 7 células de margem). */
static u16 block_at(int x, int y) {
	u16 block = UNDEFINED;
	if (x >= 0 && y >= 0 && x < gBackup.width && y < gBackup.height) {
		block = gBackup.map[y * gBackup.width + x];
	}
	if (block == UNDEFINED) {
#if VARIANT == 'F'
		int i = ((x - OFFSET + 64) & 1) | (((y - OFFSET + 64) & 1) << 1);
#else
		int i = ((x + 1) & 1) | (((y + 1) & 1) << 1);
#endif
		block = gMapHeader.layout->border[i] | 0xC00;
	}
	return block;
}
static u32 attributes_of(u16 block) {
	u32 id = block & 0x3FF;
	const struct Tileset* set = id < NUM_PRIMARY ? gMapHeader.layout->primary : gMapHeader.layout->secondary;
	if (id >= NUM_PRIMARY) {
		id -= NUM_PRIMARY;
	}
#if VARIANT == 'F'
	return ((const u32*) set->b)[id];
#else
	return ((const u16*) set->a)[id];
#endif
}
static u32 behavior_at(int x, int y) {
	return attributes_of(block_at(x, y)) & 0xFF;
}

static void draw_block(int tx, int ty, u16 block) {
	u32 id = block & 0x3FF;
	const struct Tileset* set = id < NUM_PRIMARY ? gMapHeader.layout->primary : gMapHeader.layout->secondary;
	const u16* e = set->metatiles + (id < NUM_PRIMARY ? id : id - NUM_PRIMARY) * 8;
#if VARIANT == 'F'
	u32 layer = (attributes_of(block) >> 29) & 3;
#else
	u32 layer = (attributes_of(block) >> 12) & 15;
#endif
	int at = (ty & 31) * 32 + (tx & 31);
	static const u8 cell[4] = {0, 1, 32, 33};
	for (int i = 0; i < 4; ++i) {
		int to = at + cell[i];
		TILEMAP(2)[to] = layer == 0 ? 0 : e[i];
		TILEMAP(1)[to] = layer == 0 ? e[i] : layer == 1 ? e[i + 4] : 0;
		TILEMAP(0)[to] = layer == 1 ? 0 : e[i + 4];
	}
}
/* A porta desenha-se só no ecrã (o mapa não muda): 0 = fechada, 1 = meia aberta, 2 = aberta. */
#define DOOR_TILE 1016
static void draw_door(int frame) {
	if (frame) {
		dma(DoorTiles + (frame - 1) * DOOR_ROWS * 4 * 8, (void*) (0x06000000 + DOOR_TILE * 32), DOOR_ROWS * 4 * 32);
	}
	for (int k = 0; k < DOOR_ROWS; ++k) {
		int y = g.doorY - (DOOR_ROWS - 1) + k;
		int tx = gCameraOffset.xTile + (g.doorX - gSave.pos.x) * 2;
		int ty = gCameraOffset.yTile + (y - gSave.pos.y) * 2;
		u16 block = block_at(g.doorX, y);
		draw_block(tx, ty, block);
		if (!frame) {
			continue;
		}
		/* a paleta é a da casa: a que o metatile fechado usa */
		u32 id = block & 0x3FF;
		const struct Tileset* set = id < NUM_PRIMARY ? gMapHeader.layout->primary : gMapHeader.layout->secondary;
		const u16* e = set->metatiles + (id < NUM_PRIMARY ? id : id - NUM_PRIMARY) * 8;
		for (int i = 0; i < 4; ++i) {
			int to = ((ty + (i >> 1)) & 31) * 32 + ((tx + (i & 1)) & 31);
			u16 palette = e[4 + i] & 0xF000;
			TILEMAP(2)[to] = palette | (DOOR_TILE + k * 4 + i);
			TILEMAP(1)[to] = palette;
			TILEMAP(0)[to] = 0;
		}
	}
}
/* Janela de 16x16 células à volta da câmara; `from` em coordenadas da cópia. */
static void draw_area(int col, int row, int cols, int rows) {
	for (int j = row; j < row + rows; ++j) {
		for (int i = col; i < col + cols; ++i) {
			draw_block(gCameraOffset.xTile + i * 2, gCameraOffset.yTile + j * 2, block_at(gSave.pos.x + i, gSave.pos.y + j));
		}
	}
}

static void fill_backup(void) {
	const struct MapLayout* l = gMapHeader.layout;
	gBackup.width = l->width + OFFSET * 2 + 1;
	gBackup.height = l->height + OFFSET * 2;
	gBackup.map = gBackupData;
	for (int i = 0; i < gBackup.width * gBackup.height; ++i) {
		gBackupData[i] = UNDEFINED;
	}
	for (int y = 0; y < l->height; ++y) {
		for (int x = 0; x < l->width; ++x) {
			gBackupData[(y + OFFSET) * gBackup.width + x + OFFSET] = l->map[y * l->width + x];
		}
	}
	if (gMapHeader.connections) {
		for (int c = 0; c < gMapHeader.connections->count; ++c) {
			const struct MapConnection* link = &gMapHeader.connections->list[c];
			const struct MapLayout* o = header_of(link->num)->layout;
			for (int k = 0; k < OFFSET; ++k) {
				int from = link->direction == 2 ? o->height - OFFSET + k : k;
				int to = link->direction == 2 ? k : l->height + OFFSET + k;
				for (int x = 0; x < o->width; ++x) {
					gBackupData[to * gBackup.width + x + OFFSET + (s32) link->offset] = o->map[from * o->width + x];
				}
			}
		}
	}
}

static u32 tile_bytes(const struct Tileset* set) {
	return set == &TilesetTown ? TileBytesTown : set == &TilesetRoute ? TileBytesRoute : set == &TilesetRoom ? TileBytesRoom : set == &TilesetLab ? TileBytesLab : TileBytesPrimary;
}
static void load_tileset(const struct Tileset* set, u32 at) {
	volatile void* to = (volatile void*) (0x06000000 + at * 32);
	if (set->isCompressed) {
		lz77_vram(set->tiles, to);
	} else {
		dma(set->tiles, to, tile_bytes(set));
	}
}
static void load_palettes(void) {
	for (int i = 0; i < 13 * 16; ++i) {
		gPlttUnfaded[i] = gMapHeader.layout->primary->palettes[i >> 4][i & 15];
	}
	for (int i = 0; i < 16; ++i) {
		gPlttUnfaded[15 * 16 + i] = FontPalette[i];
	}
	for (int i = 0; i < 96; ++i) {
		gPlttUnfaded[256 + i] = ObjPalettes[i];
	}
}
static void apply_fade(void) {
	int k = 16 - g.fade;
	for (int i = 0; i < 512; ++i) {
		u32 c = gPlttUnfaded[i];
		gPlttFaded[i] = (((c & 0x1F) * k) >> 4) | ((((c >> 5) & 0x1F) * k >> 4) << 5) | ((((c >> 10) & 0x1F) * k >> 4) << 10);
	}
}

/* ------------------------------------------------------------ personagens */

#if VARIANT == 'S'
#define NEG(n) ((u16) -(n))
#else
#define NEG(n) (-(n))
#endif
static const struct Subsprite Halves[] = {{NEG(8), NEG(16), 0, 1, 0, 2}, {NEG(8), 0, 0, 1, 4, 2}};
static const struct SubspriteTable HalfTables[] = {{0, 0}, {2, Halves}};

static void spawn(int i, int x, int y, int graphics, int facing, int isPlayer) {
	struct ObjectEvent* o = &gObjectEvents[i];
	struct Sprite* s = &gSprites[i];
	for (u32 k = 0; k < sizeof(*o); ++k) {
		((u8*) o)[k] = 0;
	}
	for (u32 k = 0; k < sizeof(*s); ++k) {
		((u8*) s)[k] = 0;
	}
	o->active = 1;
	o->isPlayer = isPlayer;
	o->spriteId = i;
	o->graphicsId = graphics;
	o->currentElevation = o->previousElevation = 3;
	o->currentCoords.x = o->previousCoords.x = o->initialCoords.x = x;
	o->currentCoords.y = o->previousCoords.y = o->initialCoords.y = y;
	o->facing = facing;
	s->inUse = 1;
	s->coordOffsetEnabled = 1;
	s->centerToCornerX = -8;
	s->centerToCornerY = graphics >= 3 ? -8 : -16;
	/* o velho usa a tabela de partes, como as figuras grandes */
	s->subspriteTables = graphics == 2 ? HalfTables : 0;
	s->subspriteTableNum = graphics == 2;
	s->subspriteMode = graphics == 2 ? 2 : 0;
}
static void spawn_all(int px, int py, int facing) {
	spawn(0, px, py, 0, facing, 1);
	g.objects = 1;
	for (u32 n = 0; n < N_NPCS && g.objects < MAX_OBJECTS; ++n) {
		if (Npcs[n].map == g.current) {
			g.npc[g.objects] = &Npcs[n];
			g.npcStep[g.objects] = 0;
			spawn(g.objects++, Npcs[n].x + OFFSET, Npcs[n].y + OFFSET, Npcs[n].graphics, Npcs[n].facing, 0);
		}
	}
	for (int i = g.objects; i < 16; ++i) {
		*(u8*) &gObjectEvents[i] = 0;
		gSprites[i].inUse = 0;
	}
}
static int object_at(int x, int y, int except) {
	for (int i = 0; i < g.objects; ++i) {
		const struct ObjectEvent* o = &gObjectEvents[i];
		if (i != except && ((o->currentCoords.x == x && o->currentCoords.y == y) || (i && g.npcStep[i] && o->previousCoords.x == x && o->previousCoords.y == y))) {
			return i;
		}
	}
	return -1;
}
static int blocked(int x, int y, int except) {
	if (!except && g.surf) {
		return behavior_at(x, y) != MB_WATER || object_at(x, y, except) >= 0;
	}
	return (block_at(x, y) & 0xC00) || object_at(x, y, except) >= 0;
}

/* `left` píxeis até à célula atual, vindo da anterior. */
static void place_sprite(int i, int left, int jumping) {
	static const s8 arc[16] = {0, 4, 6, 8, 9, 10, 11, 12, 12, 11, 10, 9, 8, 6, 4, 2};
	const struct ObjectEvent* o = &gObjectEvents[i];
	struct Sprite* s = &gSprites[i];
	int dir = o->facing;
	int mx = (o->currentCoords.x) * 16 + (dir == LEFT ? left : dir == RIGHT ? -left : 0);
	int my = (o->currentCoords.y) * 16 + (dir == UP ? left : dir == DOWN ? -left : 0);
	/* posição no ecrã menos o deslocamento comum, como manda o formato */
	int cx = gSave.pos.x * 16 + (s8) (gCameraOffset.xPix + gCameraPanX - gCameraOffset.xTile * 8);
	int cy = gSave.pos.y * 16 + (s8) (gCameraOffset.yPix + gCameraPanY + 8 - gCameraOffset.yTile * 8);
	int height = o->graphicsId >= 3 ? 16 : 32;
	s->x = mx - cx - gCoordOffsetX + 8;
	s->y = my + 16 - height - cy - gCoordOffsetY - s->centerToCornerY;
	s->y2 = jumping ? -arc[(32 - jumping) >> 1] : 0;
	int frame;
	int flip = 0;
	if (o->graphicsId >= 3) {
		frame = o->graphicsId == 3 ? OBJ_CHEST : OBJ_BALL;
	} else {
		int walk = left ? ((g.total >> 3) & 1 ? 1 + ((g.total >> 4) & 1) : 0) : 0;
		frame = ((dir == UP ? 3 : dir == DOWN ? 0 : 6) + walk) * 8;
		flip = dir == RIGHT;
	}
	int shape = o->graphicsId >= 3 ? 0 : 2;
	int size = o->graphicsId >= 3 ? 1 : 2;
	int sx = s->x + s->x2 + s->centerToCornerX + gCoordOffsetX;
	int sy = s->y + s->y2 + s->centerToCornerY + gCoordOffsetY;
	s->oam[0] = (sy & 0xFF) | (shape << 14);
	s->oam[1] = (sx & 0x1FF) | (flip << 12) | (size << 14);
	s->oam[2] = frame | (2 << 10) | (o->graphicsId << 12);
	s->invisible = 0;
}
/* A montada não é uma personagem: é um sprite à parte, 8 píxeis abaixo de quem leva. */
#define MOUNT 20
static void place_mount(void) {
	struct Sprite* s = &gSprites[MOUNT];
	const struct Sprite* rider = &gSprites[0];
	if (!g.surf) {
		s->inUse = 0;
		return;
	}
	if (g.surf == 1 && !s->inUse) {
		for (u32 k = 0; k < sizeof(*s); ++k) {
			((u8*) s)[k] = 0;
		}
		s->inUse = 1;
		s->coordOffsetEnabled = 1;
		s->centerToCornerX = s->centerToCornerY = -16;
		s->subpriority = 150;
	}
	int dir = gObjectEvents[0].facing;
	int bob = (g.total >> 4) & 3;
	s->y2 = bob == 0 ? 0 : bob == 2 ? -2 : -1;
	/* enquanto se salta para cima dela, espera no seu sítio */
	int left = g.surf == 1 ? g.step : 0;
	s->x = rider->x + (dir == LEFT ? -left : dir == RIGHT ? left : 0);
	s->y = rider->y + 8 + (dir == UP ? -left : dir == DOWN ? left : 0);
	if (g.surf == 2) {
		gSprites[0].y2 = s->y2;
		gSprites[0].oam[0] = ((rider->y + rider->y2 + rider->centerToCornerY + gCoordOffsetY) & 0xFF) | 0x8000;
	}
	s->oam[0] = (s->y + s->y2 - 16 + gCoordOffsetY) & 0xFF;
	s->oam[1] = ((s->x - 16 + gCoordOffsetX) & 0x1FF) | ((dir == RIGHT) << 12) | 0x8000;
	s->oam[2] = (OBJ_MOUNT + (dir == UP ? 16 : dir == DOWN ? 0 : 32)) | (2 << 10) | (5 << 12);
}
static u16 OamBuffer[4 * 33];
static void build_oam(void) {
	int n = 0;
	/* de baixo para cima: quem está mais a sul fica à frente */
	for (int y = 176; y > -40; y -= 1) {
		for (int i = 0; i < g.objects; ++i) {
			const struct Sprite* s = &gSprites[i];
			int sy = s->y + s->centerToCornerY + gCoordOffsetY + (gObjectEvents[i].graphicsId >= 3 ? 16 : 32);
			int sx = s->x + s->centerToCornerX + gCoordOffsetX;
			if (sy != y || sx < -32 || sx > 240 || n > 28 || s->invisible) {
				continue;
			}
			if (s->subspriteTables) {
				const struct SubspriteTable* t = &s->subspriteTables[s->subspriteTableNum];
				for (int k = 0; k < t->count; ++k) {
					const struct Subsprite* p = &t->list[k];
					OamBuffer[n * 4] = ((s->y + s->y2 + gCoordOffsetY + (s16) (s8) p->y) & 0xFF) | (p->shape << 14);
					int px = (s->oam[1] & 0x1000) ? -(s16) (s8) p->x - 16 : (s16) (s8) p->x;
					OamBuffer[n * 4 + 1] = ((s->x + s->x2 + gCoordOffsetX + px) & 0x1FF) | (s->oam[1] & 0x1000) | (p->size << 14);
					OamBuffer[n * 4 + 2] = s->oam[2] + p->tileOffset;
					++n;
				}
			} else {
				OamBuffer[n * 4] = s->oam[0];
				OamBuffer[n * 4 + 1] = s->oam[1];
				OamBuffer[n * 4 + 2] = s->oam[2];
				++n;
			}
		}
	}
	if (gSprites[MOUNT].inUse) {
		for (int k = 0; k < 3; ++k) {
			OamBuffer[n * 4 + k] = gSprites[MOUNT].oam[k];
		}
		++n;
	}
	for (; n < 33; ++n) {
		OamBuffer[n * 4] = 0x0200;
	}
}

/* -------------------------------------------------------- mapa e passagem */

static void enter_map(int map, int x, int y, int facing) {
	g.current = map;
	gMapHeader = *header_of(map);
	gSave.mapGroup = 0;
	gSave.mapNum = map;
	gSave.pos.x = x;
	gSave.pos.y = y;
	fill_backup();
	load_tileset(gMapHeader.layout->primary, 0);
	load_tileset(gMapHeader.layout->secondary, NUM_PRIMARY);
	load_palettes();
	gCameraOffset.xPix = gCameraOffset.yPix = gCameraOffset.xTile = gCameraOffset.yTile = 0;
	gCameraPanX = 0;
	gCameraPanY = 32;
	g.totalX = g.totalY = 0;
	gCoordOffsetX = 0;
	gCoordOffsetY = -40;
	draw_area(0, 0, 16, 16);
	spawn_all(x + OFFSET, y + OFFSET, facing);
}
/* Passagem a pé para o mapa ligado: tudo muda de coordenadas, nada salta no ecrã. */
static void cross_map(int map, int shiftY) {
	struct ObjectEvent player = gObjectEvents[0];
	g.current = map;
	gMapHeader = *header_of(map);
	gSave.mapNum = map;
	gSave.pos.y += shiftY;
	fill_backup();
	load_tileset(gMapHeader.layout->secondary, NUM_PRIMARY);
	load_palettes();
	spawn_all(0, 0, player.facing);
	gObjectEvents[0] = player;
	gObjectEvents[0].currentCoords.y += shiftY;
	gObjectEvents[0].previousCoords.y += shiftY;
	draw_area(0, 0, 16, 16);
}

static void move_camera(void) {
	/* no início do passo a posição avança uma célula e a margem é redesenhada */
	gSave.pos.x += g.dx;
	gSave.pos.y += g.dy;
	gCameraOffset.xTile = (gCameraOffset.xTile + g.dx * 2) & 31;
	gCameraOffset.yTile = (gCameraOffset.yTile + g.dy * 2) & 31;
	if (gSave.pos.y < 0 && g.current == TOWN) {
		cross_map(ROUTE, LayoutRoute.height);
	} else if (g.current == ROUTE && gSave.pos.y >= LayoutRoute.height) {
		cross_map(TOWN, -LayoutRoute.height);
	} else if (g.dx) {
		draw_area(g.dx > 0 ? 15 : 0, 0, 1, 16);
	} else {
		draw_area(0, g.dy > 0 ? 15 : 0, 16, 1);
	}
}
enum { NO_SCENE, ENTER_OPEN, ENTER_WALK, ENTER_CLOSE, LEAVE_WAIT, LEAVE_WALK, LEAVE_CLOSE };

static void take_step(int dir) {
	struct ObjectEvent* o = &gObjectEvents[0];
	o->facing = dir;
	g.dx = dir == RIGHT ? 1 : dir == LEFT ? -1 : 0;
	g.dy = dir == DOWN ? 1 : dir == UP ? -1 : 0;
	o->previousCoords = o->currentCoords;
	o->currentCoords.x += g.dx;
	o->currentCoords.y += g.dy;
	g.speed = 1;
	g.step = 16;
	move_camera();
}
static void begin_step(int dir) {
	struct ObjectEvent* o = &gObjectEvents[0];
	o->facing = dir;
	g.dx = dir == RIGHT ? 1 : dir == LEFT ? -1 : 0;
	g.dy = dir == DOWN ? 1 : dir == UP ? -1 : 0;
	int x = o->currentCoords.x + g.dx;
	int y = o->currentCoords.y + g.dy;
	u32 behavior = behavior_at(x, y);
	if (dir == UP && behavior == 0x69) {
		g.homeX = o->currentCoords.x - OFFSET;
		g.homeY = o->currentCoords.y - OFFSET;
		g.warpTo = g.homeX > 20 ? LAB : ROOM;
		g.warpX = g.warpTo == LAB ? 7 : 5;
		g.warpY = g.warpTo == LAB ? 12 : 7;
		g.doorX = x;
		g.doorY = y;
		g.scene = ENTER_OPEN;
		g.tick = 0;
		return;
	}
	if (dir == DOWN && behavior == 0x65 && g.current >= ROOM) {
		g.warpTo = TOWN;
		g.warpX = g.homeX;
		g.warpY = g.homeY - 1; /* chega-se em cima da porta, aberta */
		g.fadeStep = 1;
		return;
	}
	if (g.surf && !(block_at(x, y) & 0xC00) && object_at(x, y, 0) < 0) {
		g.surf = 0; /* de volta a terra */
	}
	if (dir == DOWN && behavior == 0x3B && !g.surf && !blocked(x, y + 1, 0)) {
		g.jump = 32;
	} else if (blocked(x, y, 0)) {
		return;
	}
	o->previousCoords = o->currentCoords;
	o->currentCoords.x = x;
	o->currentCoords.y = y;
	g.speed = (g.keys & KEY_B) && !g.jump ? 2 : 1;
	g.step = 16;
	move_camera();
}
static void walk(void) {
	struct ObjectEvent* o = &gObjectEvents[0];
	if (!g.step && !g.scene) {
		int dir = g.keys & KEY_DOWN ? DOWN : g.keys & KEY_UP ? UP : g.keys & KEY_LEFT ? LEFT : g.keys & KEY_RIGHT ? RIGHT : 0;
		if (g.jump) {
			o->previousCoords = o->currentCoords;
			++o->currentCoords.y;
			g.step = 16;
			move_camera();
		} else if (dir) {
			begin_step(dir);
		}
	}
	if (g.step) {
		g.step -= g.speed;
		gCameraOffset.xPix += g.dx * g.speed;
		gCameraOffset.yPix += g.dy * g.speed;
		g.totalX -= g.dx * g.speed;
		g.totalY -= g.dy * g.speed;
		if (g.jump) {
			--g.jump;
		}
	}
	gCoordOffsetX = g.totalX - gCameraPanX;
	gCoordOffsetY = g.totalY - gCameraPanY - 8;
}
/* Entrar e sair de uma casa: a porta abre, passa-se, a porta fecha. */
static void door_scene(void) {
	int t = g.tick++;
	switch (g.scene) {
	case ENTER_OPEN:
		if (t == 0 || t == 5) {
			draw_door(t ? 2 : 1);
		} else if (t == 10) {
			take_step(UP);
			g.scene = ENTER_WALK;
		}
		break;
	case ENTER_WALK:
	case LEAVE_WALK:
		if (!g.step) {
			g.scene = g.scene == ENTER_WALK ? ENTER_CLOSE : LEAVE_CLOSE;
			g.tick = 0;
		}
		break;
	case LEAVE_WAIT:
		if (!g.fadeStep) {
			take_step(DOWN);
			g.scene = LEAVE_WALK;
		}
		break;
	default:
		if (t == 0 || t == 5) {
			draw_door(t ? 0 : 1);
		} else if (t == 8) {
			g.fadeStep = g.scene == ENTER_CLOSE;
			g.scene = NO_SCENE;
		}
	}
}
static void wander(int i) {
	struct ObjectEvent* o = &gObjectEvents[i];
	if (g.npcStep[i]) {
		--g.npcStep[i];
		return;
	}
	if (!g.npc[i]->wanders) {
		return;
	}
	g.seed = g.seed * 1103515245 + 12345;
	if ((g.seed >> 24) > 3) {
		return;
	}
	int dir = 1 + ((g.seed >> 16) & 3);
	int x = o->currentCoords.x + (dir == RIGHT) - (dir == LEFT);
	int y = o->currentCoords.y + (dir == DOWN) - (dir == UP);
	o->facing = dir;
	int rx = x - o->initialCoords.x, ry = y - o->initialCoords.y;
	if (rx < -3 || rx > 3 || ry < -2 || ry > 2 || blocked(x, y, i)) {
		return;
	}
	o->previousCoords = o->currentCoords;
	o->currentCoords.x = x;
	o->currentCoords.y = y;
	g.npcStep[i] = 15;
}

/* ------------------------------------------------------------------ texto */

#define TEXT_MAP ((volatile u16*) 0x0600F800)
static void clear_text(void) {
	for (int i = 0; i < 640; ++i) {
		TEXT_MAP[i] = 0;
	}
}
static void draw_box(const u8* text, int row, int lines) {
	for (int y = 0; y < lines + 2; ++y) {
		for (int x = 1; x < 29; ++x) {
			int inside = y > 0 && y <= lines && x > 1 && x < 28;
			u16 tile = inside ? text[(y - 1) * 26 + x - 2] : y == 0 || y == lines + 1 ? TILE_FRAME : GLYPH_SPACE;
			TEXT_MAP[(row + y) * 32 + x] = tile | 0xF000 | (y == lines + 1 ? 0x800 : 0);
		}
	}
}
static void talk(void) {
	const struct ObjectEvent* o = &gObjectEvents[0];
	int x = o->currentCoords.x + (o->facing == RIGHT) - (o->facing == LEFT);
	int y = o->currentCoords.y + (o->facing == DOWN) - (o->facing == UP);
	int who = object_at(x, y, 0);
	const u8* text = 0;
	if (who > 0 && !g.npcStep[who]) {
		static const u8 back[5] = {0, UP, DOWN, RIGHT, LEFT};
		gObjectEvents[who].facing = back[o->facing];
		text = g.npc[who]->text;
	} else if (g.current == TOWN && x == 14 + OFFSET && y == 12 + OFFSET) {
		text = TextSign;
	} else if (!g.surf && behavior_at(x, y) == MB_WATER) {
		g.surf = 1;
		take_step(o->facing);
		g.jump = 16;
	}
	if (text) {
		draw_box(text, 15, 2);
		g.box = 1;
	}
}

/* ------------------------------------------------------------------ ciclo */

/* Entre dois mapas os jogos passam uns quadros fora da rotina do mundo, às escuras. */
#define LOAD_FRAMES 24
static void loading(void) {
	if (g.load == LOAD_FRAMES - 4) {
		enter_map(g.warpTo, g.warpX, g.warpY, g.warpTo >= ROOM ? UP : DOWN);
		if (g.warpTo == TOWN) {
			g.doorX = g.warpX + OFFSET;
			g.doorY = g.warpY + OFFSET;
			g.scene = LEAVE_WAIT;
			draw_door(2);
		}
	}
	apply_fade();
	if (!--g.load) {
		gMain.callback2 = CB2_OVERWORLD;
		g.fadeStep = -1;
	}
}

static void overworld(void) {
	if (g.scene == LEAVE_WAIT) {
		door_scene();
	}
	if (g.fadeStep) {
		g.fade += g.fadeStep;
		if (g.fade == 16) {
			g.fadeStep = 0;
			g.load = LOAD_FRAMES;
			gMain.callback2 = CB2_OTHER;
		} else if (!g.fade) {
			g.fadeStep = 0;
		}
	} else if (g.box) {
		if (g.pressed & (KEY_A | KEY_B)) {
			clear_text();
			g.box = 0;
		}
	} else {
		if ((g.pressed & KEY_A) && !g.step) {
			talk();
		}
		if (!g.box) {
			if (g.scene) {
				door_scene();
			}
			walk();
			if (g.surf == 1 && !g.step) {
				g.surf = 2;
			}
		}
	}
	for (int i = 1; i < g.objects; ++i) {
		if (!g.box) {
			wander(i);
		}
	}
	place_sprite(0, g.step, g.surf == 1 ? g.jump * 2 : g.jump);
	gSprites[0].invisible = g.scene == ENTER_CLOSE || g.scene == LEAVE_WAIT || (g.fadeStep == 1 && g.current == TOWN);
	place_mount();
	for (int i = 1; i < g.objects; ++i) {
		place_sprite(i, g.npcStep[i], 0);
	}
	build_oam();
	apply_fade();
}

int main(void) {
	for (int i = 0; i < 80; ++i) {
		gSprites[i].inUse = 0;
	}
#ifdef SAVE_POINTER
	SAVE_POINTER = &gSave;
#endif
	REG_DISPCNT = DCNT_BLANK;
	dma(ObjTiles, (void*) 0x06010000, ObjTileBytes);
	dma(FontTiles, (void*) 0x06008000, FontTileBytes);
	clear_text();
	/* janela 0 sempre ligada e do tamanho do ecrã, como nos jogos que se imitam */
	REG16(0x04000048) = 0x1F1F;
	REG16(0x0400004A) = 0x0101;
	REG16(0x04000040) = 0x00FF;
	REG16(0x04000044) = 0x00FF;
	REG16(0x04000042) = 0xFFFF;
	REG16(0x04000046) = 0xFFFF;
	REG_BG0CNT = BGCNT(0, 2, 31, 0);
	REG_BG1CNT = BGCNT(1, 0, 29, 0);
	REG_BG2CNT = BGCNT(2, 0, 28, 0);
	REG_BG3CNT = BGCNT(3, 0, 30, 0);
	g.seed = 20261230;
	g.fade = 15;
	g.fadeStep = -1;
	gMain.callback2 = CB2_OVERWORLD;
	enter_map(TOWN, 19, 15, DOWN);
	REG_DISPSTAT = 8;
	REG_IE = 1;
	REG_IME = 1;
	for (;;) {
		u16 now = ~REG_KEYINPUT & 0x3FF;
		g.pressed = now & ~g.keys;
		g.keys = now;
		++g.total;
		if (g.pressed & KEY_SELECT && !g.box && !g.fadeStep && !g.load && !g.step) {
			g.help ^= 1;
			gMain.callback2 = g.help ? CB2_OTHER : CB2_OVERWORLD;
			clear_text();
			if (g.help) {
				draw_box(TextHelp, 3, 12);
			}
		}
		if (g.load) {
			loading();
		} else if (!g.help) {
			overworld();
		}
		gMain.intrCheck &= ~1;
		vblank_wait();
		gMain.intrCheck |= 1;
		dma(gPlttFaded, (void*) 0x05000000, 1024);
		dma(OamBuffer, (void*) 0x07000000, sizeof(OamBuffer));
		dma(TILEMAP(0), (void*) 0x0600E800, 0x800);
		dma(TILEMAP(1), (void*) 0x0600E000, 0x800);
		dma(TILEMAP(2), (void*) 0x0600F000, 0x800);
		u16 h = gCameraOffset.xPix + gCameraPanX;
		u16 v = gCameraOffset.yPix + gCameraPanY + 8;
		REG_BG1HOFS = REG_BG2HOFS = REG_BG3HOFS = h;
		REG_BG1VOFS = REG_BG2VOFS = REG_BG3VOFS = v;
		REG_DISPCNT = g.help ? DCNT_MODE0 | DCNT_BG0 : DCNT_MODE0 | DCNT_OBJ_1D | DCNT_BG0 | DCNT_BG1 | DCNT_BG2 | DCNT_BG3 | DCNT_OBJ | 0x6000;
	}
}
