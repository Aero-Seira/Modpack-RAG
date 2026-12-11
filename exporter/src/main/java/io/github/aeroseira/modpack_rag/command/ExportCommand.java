package io.github.aeroseira.modpack_rag.command;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.context.CommandContext;

import io.github.aeroseira.modpack_rag.export.ExporterService;

import net.minecraft.commands.CommandSourceStack;
import net.minecraft.commands.Commands;
import net.minecraft.network.chat.Component;
import net.minecraft.server.MinecraftServer;
import net.neoforged.bus.api.SubscribeEvent;
import net.neoforged.neoforge.event.RegisterCommandsEvent;

/**
 * 命令：{@code /modpack_rag dump} —— 触发异步导出。
 *
 * <p>发布独立 v1 快照并更新 {@code <serverDir>/modpack-rag/latest.json}。
 */
public final class ExportCommand {

    private ExportCommand() {}

    @SubscribeEvent
    public static void onRegisterCommands(RegisterCommandsEvent event) {
        register(event.getDispatcher());
    }

    private static void register(CommandDispatcher<CommandSourceStack> dispatcher) {
        dispatcher.register(
                Commands.literal("modpack_rag")
                        .requires(src -> src.hasPermission(2))
                        .then(Commands.literal("dump").executes(ExportCommand::runDump)));
    }

    private static int runDump(CommandContext<CommandSourceStack> ctx) {
        CommandSourceStack src = ctx.getSource();
        MinecraftServer server = src.getServer();
        src.sendSuccess(() -> Component.translatableWithFallback(
                "modpack_rag.export.start", "[Modpack-RAG] Starting snapshot export…"), true);

        // 进度回报切回 server thread 再发消息（聊天 API 非线程安全）。
        ExporterService.get().startAsync(server,
                message -> server.execute(() -> src.sendSystemMessage(message)));
        return Command.SINGLE_SUCCESS;
    }
}
