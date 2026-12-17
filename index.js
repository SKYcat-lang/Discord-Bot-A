import { Client, Collection, GatewayIntentBits, Partials, REST, Routes } from 'discord.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { startAdminServer } from './api.js';
import { registerMessageTracker, getActiveTrials } from './commands/trial.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const loadCommands = async (client) => {
    const commandsDir = path.join(__dirname, 'commands');
    const commandFiles = fs.readdirSync(commandsDir).filter(file => file.endsWith('.js'));
    return Promise.all(commandFiles.map(async (file) => {
        const command = await import(`./commands/${file}`);
        client.commands.set(command.data.name, command);
        return command.data.toJSON();
    }));
};

const main = async () => {
    const config = loadConfig();
    const { clientId, TOKEN } = config;

    if (!clientId || !TOKEN) {
        console.error('Config 파일 또는 환경변수의 필수 값(clientId, TOKEN)이 누락되었습니다.');
        return;
    }

    const client = new Client({
        intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
        partials: [Partials.Channel]
    });

    client.commands = new Collection();
    const commands = await loadCommands(client);

    registerMessageTracker(client);

    startAdminServer({ config, client, getActiveTrials });

    client.once('ready', async () => {
        console.log('디스코드 봇이 준비되었습니다.');
        const rest = new REST({ version: '10' }).setToken(TOKEN);
        try {
            await rest.put(Routes.applicationCommands(clientId), { body: commands });
            console.log('명령어가 성공적으로 등록되었습니다.');
        } catch (error) {
            console.error('명령어 등록에 실패했습니다: ', error);
        }
    });

    client.on('interactionCreate', async interaction => {
        try {
            // 슬래시 명령어 처리
            if (interaction.isChatInputCommand()) {
                const command = client.commands.get(interaction.commandName);
                if (!command) return;
                await command.execute(interaction);
                return;
            }
            // 컨텍스트 메뉴(메시지/유저) 처리
            if (interaction.isMessageContextMenuCommand() || interaction.isUserContextMenuCommand()) {
                const command = client.commands.get(interaction.commandName);
                if (!command) return;
                await command.execute(interaction);
                return;
            }
        } catch (error) {
            console.error('명령어 실행 오류: ', error);
        }
    });

    await client.login(TOKEN);
};

main();
