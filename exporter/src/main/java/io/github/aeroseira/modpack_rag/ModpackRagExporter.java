package io.github.aeroseira.modpack_rag;

import com.mojang.logging.LogUtils;

import io.github.aeroseira.modpack_rag.command.ExportCommand;

import net.neoforged.bus.api.IEventBus;
import net.neoforged.fml.ModContainer;
import net.neoforged.fml.common.Mod;
import net.neoforged.neoforge.common.NeoForge;

import org.slf4j.Logger;

/**
 * Modpack-RAG Exporter —— 主入口（NeoForge 1.21.1）。
 *
 * <p>职责：注册 /modpack_rag 命令。导出逻辑见 {@link io.github.aeroseira.modpack_rag.export.ExporterService}。
 * 契约见仓库 docs/snapshot-contract.md。
 */
@Mod(ModpackRagExporter.MOD_ID)
public final class ModpackRagExporter {

    public static final String MOD_ID = "modpack_rag";

    public static String version() {
        return net.neoforged.fml.ModList.get()
                .getModContainerById(MOD_ID)
                .orElseThrow()
                .getModInfo()
                .getVersion()
                .toString();
    }

    public static final Logger LOGGER = LogUtils.getLogger();

    public ModpackRagExporter(IEventBus modEventBus, ModContainer modContainer) {
        // 命令注册是游戏事件（非 mod 加载事件），走 NeoForge.EVENT_BUS。
        NeoForge.EVENT_BUS.register(ExportCommand.class);
        NeoForge.EVENT_BUS.register(io.github.aeroseira.modpack_rag.export.ExporterService.class);
        if (net.neoforged.fml.loading.FMLEnvironment.dist
                == net.neoforged.api.distmarker.Dist.CLIENT)
            NeoForge.EVENT_BUS.register(
                    io.github.aeroseira.modpack_rag.client.ClientSupplement.class);
        LOGGER.info("[{}] initialized (NeoForge exporter)", MOD_ID);
    }
}
