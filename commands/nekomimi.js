import { EmbedBuilder, SlashCommandBuilder } from 'discord.js';

export const data = new SlashCommandBuilder()
	.setName('네코')
	.setDescription('무작위로 귀여운 고양이 귀 소녀의 사진을 출력합니다.');

export async function execute(interaction) {
	try {
		const res = await fetch('https://nekos.life/api/v2/img/neko', {
			signal: AbortSignal.timeout(8000),
		});
		if (!res.ok) {
			throw new Error(`HTTP ${res.status}`);
		}
		const payload = await res.json();
		if (!payload?.url) {
			throw new Error('이미지 URL이 응답에 없습니다.');
		}
		const exampleEmbed = new EmbedBuilder()
			.setColor('#ffffff')
			.setTitle('Neko Image!')
			.setImage(payload.url);

		await interaction.reply({ embeds: [exampleEmbed] });
	} catch (error) {
		console.error('네코 이미지 조회 실패:', error);
		await interaction.reply({
			content: '이미지를 불러오는 중 오류가 발생했습니다. 잠시 후 다시 시도해주세요.',
			ephemeral: true,
		});
	}
}
