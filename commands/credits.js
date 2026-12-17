import { SlashCommandBuilder, EmbedBuilder } from 'discord.js';
import { getOrCreateCredit } from '../services/creditService.js';

export const data = new SlashCommandBuilder()
    .setName('크레딧')
    .setDescription('자신의 현재 소셜 크레딧을 표시합니다.');

export async function execute(interaction) {
    const user = interaction.user;
    let socialCredit = null;

    try {
        socialCredit = getOrCreateCredit(user.id);
    } catch (error) {
        console.error('사회 신용 점수 조회에 실패했습니다. : ', error);
    }

    if (socialCredit !== null) {
        const avatarURL = user.displayAvatarURL({ format: 'png', dynamic: true, size: 2048 });
        const embed = new EmbedBuilder()
            .setColor('FF0000')
            .setDescription(`\`\`소셜 크레딧: ${socialCredit}\`\``)
            .setAuthor({ name: `${user.username}`, iconURL: avatarURL });
        await interaction.reply({ embeds: [embed], components: [] });
    } else {
        await interaction.reply(`${user.username}의 소셜 크레딧을 조회하는데 실패했습니다.`);
    }
}
