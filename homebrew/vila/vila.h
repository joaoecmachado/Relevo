/* Relevo Vila — estruturas em memória. Código original deste projeto, licença MIT.
 *
 * Os campos e os endereços seguem a disposição que os jogos de aventura deste
 * sistema usam para mapas e personagens (são factos sobre o formato, medidos
 * por fora). É isso que permite testar a vista em voxels sem nenhum jogo
 * comercial. VARIANT escolhe uma das três disposições. */
#ifndef VILA_H
#define VILA_H
#include "gba.h"

struct Tileset {
	u8 isCompressed;
	u8 isSecondary;
	const u32* tiles;
	const u16 (*palettes)[16];
	const u16* metatiles;
	const void* a; /* F: rotina; E e S: atributos (u16) */
	const void* b; /* F: atributos (u32); E e S: rotina */
};
struct MapLayout {
	s32 width;
	s32 height;
	const u16* border;
	const u16* map;
	const struct Tileset* primary;
	const struct Tileset* secondary;
	u8 borderWidth;
	u8 borderHeight;
};
struct MapConnection {
	u8 direction;
	u32 offset;
	u8 group;
	u8 num;
};
struct MapConnections {
	s32 count;
	const struct MapConnection* list;
};
struct MapHeader {
	const struct MapLayout* layout;
	const void* events;
	const void* scripts;
	const struct MapConnections* connections;
	u16 music;
	u16 layoutId;
	u8 section;
	u8 cave;
	u8 weather;
	u8 type;
	u8 rest[4];
};
struct BackupLayout {
	s32 width;
	s32 height;
	u16* map;
};
struct Coords {
	s16 x;
	s16 y;
};
struct ObjectEvent {
	u32 active : 1;
	u32 pad0 : 12;
	u32 invisible : 1;
	u32 offScreen : 1;
	u32 pad1 : 1;
	u32 isPlayer : 1;
	u32 pad2 : 15;
	u8 spriteId;
	u8 graphicsId;
	u8 movementType;
	u8 trainerType;
	u8 localId;
	u8 mapNum;
	u8 mapGroup;
	u8 currentElevation : 4;
	u8 previousElevation : 4;
	struct Coords initialCoords;
	struct Coords currentCoords;
	struct Coords previousCoords;
	u16 facing : 4;
	u16 movement : 4;
	u16 range : 8;
	u8 rest[10];
};
struct Subsprite {
#if VARIANT == 'S'
	u16 x;
	u16 y;
#else
	s8 x;
	s8 y;
#endif
	u16 shape : 2;
	u16 size : 2;
	u16 tileOffset : 10;
	u16 priority : 2;
};
struct SubspriteTable {
	u8 count;
	const struct Subsprite* list;
};
struct Sprite {
	u16 oam[4];
	const void* anims;
	const void* images;
	const void* affineAnims;
	const void* template;
	const struct SubspriteTable* subspriteTables;
	const void* callback;
	s16 x, y;
	s16 x2, y2;
	s8 centerToCornerX;
	s8 centerToCornerY;
	u8 anim[4];
	s16 data[8];
	u8 inUse : 1;
	u8 coordOffsetEnabled : 1;
	u8 invisible : 1;
	u8 flagsA : 5;
	u8 flagsB;
	u16 sheetTileStart;
	u8 subspriteTableNum : 6;
	u8 subspriteMode : 2;
	u8 subpriority;
};
struct Main {
	const void* callback1;
	const void* callback2;
	const void* saved[5];
	u16 intrCheck;
};
struct CameraOffset {
	u8 xPix;
	u8 yPix;
	u8 xTile;
	u8 yTile;
};
struct SaveBlock1 {
	struct Coords pos;
	s8 mapGroup;
	s8 mapNum;
};

#define AT(type, address) (*(type*) (address))
#if VARIANT == 'F'
#define gMapHeader AT(struct MapHeader, 0x02036DFC)
#define gBackup AT(struct BackupLayout, 0x03005040)
#define gObjectEvents ((struct ObjectEvent*) 0x02036E38)
#define gMain AT(struct Main, 0x030030F0)
#define SAVE_POINTER AT(struct SaveBlock1*, 0x03005008)
#define gSprites ((struct Sprite*) 0x0202063C)
#define gCoordOffsetX AT(s16, 0x02021BC8)
#define gCoordOffsetY AT(s16, 0x02021BCA)
#define gPlttUnfaded ((u16*) 0x020371F8)
#define gPlttFaded ((u16*) 0x020375F8)
#define gCameraOffset AT(struct CameraOffset, 0x03000E90)
#define gCameraPanX AT(s16, 0x03000E98)
#define gCameraPanY AT(s16, 0x03000E9A)
#elif VARIANT == 'E'
#define gMapHeader AT(struct MapHeader, 0x02037318)
#define gBackup AT(struct BackupLayout, 0x03005DC0)
#define gObjectEvents ((struct ObjectEvent*) 0x02037350)
#define gMain AT(struct Main, 0x030022C0)
#define SAVE_POINTER AT(struct SaveBlock1*, 0x03005D8C)
#define gSprites ((struct Sprite*) 0x02020630)
#define gCoordOffsetX AT(s16, 0x02021BBC)
#define gCoordOffsetY AT(s16, 0x02021BBE)
#define gPlttUnfaded ((u16*) 0x02037714)
#define gPlttFaded ((u16*) 0x02037B14)
#define gCameraOffset AT(struct CameraOffset, 0x03000E20)
#define gCameraPanX AT(s16, 0x03000E28)
#define gCameraPanY AT(s16, 0x03000E2A)
#else
#define gMapHeader AT(struct MapHeader, 0x0202E828)
#define gBackup AT(struct BackupLayout, 0x03004870)
#define gObjectEvents ((struct ObjectEvent*) 0x030048A0)
#define gMain AT(struct Main, 0x03001770)
#define gSprites ((struct Sprite*) 0x02020004)
#define gCoordOffsetX AT(s16, 0x030024D0)
#define gCoordOffsetY AT(s16, 0x030027E0)
#define gPlttUnfaded ((u16*) 0x0202EAC8)
#define gPlttFaded ((u16*) 0x0202EEC8)
#define gCameraOffset AT(struct CameraOffset, 0x03000590)
#define gCameraPanX AT(s16, 0x03000598)
#define gCameraPanY AT(s16, 0x0300059A)
#endif
#ifdef SAVE_POINTER
#define gSave AT(struct SaveBlock1, 0x02025500)
#else
#define gSave AT(struct SaveBlock1, 0x02025734)
#endif

/* Marcas que o leitor compara com callback2 (não são rotinas a sério). */
#define CB2_OVERWORLD ((const void*) 0x08001001)
#define CB2_OTHER ((const void*) 0x08002001)

extern const u16 Palettes[];
extern const struct Tileset TilesetPrimary, TilesetTown, TilesetRoute, TilesetRoom, TilesetLab, TilesetOffice;
extern const u32 TileBytesPrimary, TileBytesTown, TileBytesRoute, TileBytesRoom, TileBytesLab, TileBytesOffice;
extern const struct MapLayout LayoutTown, LayoutRoute, LayoutRoom, LayoutLab, LayoutOffice;
extern const u32 DoorTiles[], ObjTiles[], ObjTileBytes, FontTiles[], FontTileBytes;
extern const u16 ObjPalettes[], FontPalette[];
extern const u8 TextSign[], TextFriend[], TextElder[], TextChest[], TextRoom[], TextLab[], TextBall[], TextHelp[];

_Static_assert(sizeof(struct Tileset) == 0x18, "Tileset");
_Static_assert(sizeof(struct MapHeader) == 0x1C, "MapHeader");
_Static_assert(sizeof(struct MapConnection) == 12, "MapConnection");
_Static_assert(sizeof(struct ObjectEvent) == 0x24, "ObjectEvent");
_Static_assert(sizeof(struct Sprite) == 0x44, "Sprite");
#endif
