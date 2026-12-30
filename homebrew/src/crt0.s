@ Relevo Demo — arranque. Código original deste projeto, licença MIT.
@
@ Nota: a área do logótipo do cabeçalho (0x04–0x9F) fica deliberadamente a
@ zeros. Esse bitmap é propriedade de terceiros e este repositório não o
@ inclui. A ROM arranca em emuladores com BIOS de substituição (HLE), como o
@ core usado pelo Relevo; não arranca em hardware real.

	.section .crt0, "ax"
	.global _start
	.arm
_start:
	b	rom_start		@ 0x00 instrução de entrada
	.space	156			@ 0x04 área do logótipo: vazia de propósito
	.ifdef	VILA
	.ascii	"RELEVO VILA\0"		@ 0xA0 título (12 bytes)
	.ascii	"RLV"			@ 0xAC código inventado: RLV + variante
	.byte	VILA
	.else
	.ascii	"RELEVO DEMO\0"		@ 0xA0 título (12 bytes)
	.ascii	"RLVD"			@ 0xAC código inventado para este homebrew
	.endif
	.ascii	"00"			@ 0xB0
	.byte	0x96			@ 0xB2 valor fixo do formato
	.byte	0x00			@ 0xB3
	.byte	0x00			@ 0xB4
	.space	7			@ 0xB5
	.byte	0x00			@ 0xBC versão
	.byte	0x00			@ 0xBD complemento (preenchido por build.sh)
	.space	2			@ 0xBE

	.ifdef	VILA
	.word	MapGroups		@ 0xC0 tabela de mapas, para o leitor a encontrar
	.endif
rom_start:				@ 0xC0 (0xC4 na vila)
	mov	r0, #0xD2		@ modo IRQ, interrupções inibidas
	msr	cpsr_c, r0
	ldr	sp, =0x03007FA0
	mov	r0, #0x1F		@ modo sistema
	msr	cpsr_c, r0
	ldr	sp, =0x03007F00

	ldr	r0, =__data_lma		@ copia .data para a IWRAM
	ldr	r1, =__data_start
	ldr	r2, =__data_end
1:	cmp	r1, r2
	ldrlo	r3, [r0], #4
	strlo	r3, [r1], #4
	blo	1b

	ldr	r1, =__bss_start	@ limpa .bss
	ldr	r2, =__bss_end
	mov	r3, #0
2:	cmp	r1, r2
	strlo	r3, [r1], #4
	blo	2b

	ldr	r0, =0x03007FFC		@ vetor de interrupções do utilizador
	ldr	r1, =irq_handler
	str	r1, [r0]

	ldr	r0, =main
	mov	lr, pc
	bx	r0
3:	b	3b

	.pool

@ Rotina de interrupção mínima: confirma em REG_IF e no espelho da BIOS
@ (0x03007FF8) tudo o que estiver ativo e pedido.
	.arm
	.align	2
irq_handler:
	mov	r0, #0x04000000
	ldr	r1, [r0, #0x200]	@ IE | IF << 16
	and	r1, r1, r1, lsr #16	@ IE & IF
	add	r3, r0, #0x200
	strh	r1, [r3, #2]		@ REG_IF
	ldrh	r2, [r0, #-8]		@ espelho da BIOS
	orr	r2, r2, r1
	strh	r2, [r0, #-8]
	bx	lr
