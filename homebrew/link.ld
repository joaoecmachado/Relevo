/* Relevo Demo — mapa de memória. Código original deste projeto, licença MIT. */
ENTRY(_start)

MEMORY {
	rom   (rx)  : ORIGIN = 0x08000000, LENGTH = 4M
	iwram (rwx) : ORIGIN = 0x03000000, LENGTH = 30K
	ewram (rwx) : ORIGIN = 0x02000000, LENGTH = 256K
}

SECTIONS {
	.text : {
		KEEP(*(.crt0))
		*(.text*)
		*(.rodata*)
		. = ALIGN(4);
	} > rom

	.data : {
		__data_start = .;
		*(.data*)
		. = ALIGN(4);
		__data_end = .;
	} > iwram AT> rom
	__data_lma = LOADADDR(.data);

	.bss (NOLOAD) : {
		__bss_start = .;
		*(.bss*)
		*(COMMON)
		. = ALIGN(4);
		__bss_end = .;
	} > iwram

	.ewram (NOLOAD) : {
		*(.ewram*)
	} > ewram

	/DISCARD/ : {
		*(.ARM.exidx*)
		*(.ARM.extab*)
		*(.ARM.attributes)
		*(.comment)
		*(.note*)
	}
}
