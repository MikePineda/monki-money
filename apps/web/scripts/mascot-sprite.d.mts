/** Types for mascot-sprite.mjs, so the web specs can import it. */
export declare const MASCOT_VIEWBOX: string
export declare const MASCOT_COLOR_PROPERTIES: readonly string[]
export declare function validateMascotSource(pose: string, source: string): string[]
export declare function toMascotSymbol(pose: string, source: string): string
export declare function buildMascotSprite(sources: Record<string, string>): string
