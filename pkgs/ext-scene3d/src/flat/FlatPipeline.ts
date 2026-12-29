import { max, sRGBTransferOETF, texture, uv, vec4 } from "three/tsl";
import * as THREE from "three/webgpu";
import { SHADOW_CATCHER_LAYER } from "../runtime/primitives";

/**
 * Draws a scene with its own materials under a fixed light, over its ground
 * shadow.
 *
 * The output target holds premultiplied RGBA8 whose colors are sRGB. The scene
 * is blended in linear light first: the sRGB curve has to run on colors without
 * their alpha, or whatever is half transparent turns too bright.
 */
export class FlatPipeline {
	private readonly light = new THREE.HemisphereLight(0xffffff, 0x665f55, 3);
	private readonly linear = new THREE.RenderTarget(1, 1, {
		samples: 4,
		type: THREE.HalfFloatType,
		minFilter: THREE.NearestFilter,
		magFilter: THREE.NearestFilter,
	});
	private readonly output = new THREE.RenderTarget(1, 1, {
		depthBuffer: false,
	});
	private readonly encodeQuad = new THREE.QuadMesh(
		createEncodeMaterial(this.linear.texture),
	);

	/** Renders the flat view and returns the target holding the result. */
	public render(
		renderer: THREE.WebGPURenderer,
		scene: THREE.Scene,
		camera: THREE.Camera,
		width: number,
		height: number,
	): THREE.RenderTarget {
		this.linear.setSize(width, height);
		this.output.setSize(width, height);

		scene.add(this.light);
		camera.layers.enable(SHADOW_CATCHER_LAYER);
		renderer.setRenderTarget(this.linear);
		renderer.render(scene, camera);
		camera.layers.disable(SHADOW_CATCHER_LAYER);
		scene.remove(this.light);

		renderer.setRenderTarget(this.output);
		this.encodeQuad.render(renderer);
		return this.output;
	}

	public dispose(): void {
		this.linear.dispose();
		this.output.dispose();
		(this.encodeQuad.material as THREE.Material).dispose();
		this.encodeQuad.geometry.dispose();
	}
}

// Helpers

/** Writes premultiplied linear colors as premultiplied sRGB colors. */
function createEncodeMaterial(source: THREE.Texture): THREE.NodeMaterial {
	const linear = texture(source).sample(uv());
	const color = sRGBTransferOETF(
		linear.rgb.div(max(linear.a, 1e-4)).clamp(0, 1),
	) as THREE.Node<"vec3">;
	const material = new THREE.NodeMaterial();
	material.fragmentNode = vec4(color.mul(linear.a), linear.a);
	material.blending = THREE.NoBlending;
	material.depthTest = false;
	material.depthWrite = false;
	return material;
}
