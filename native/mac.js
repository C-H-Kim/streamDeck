ObjC.import("AppKit");

function imageFromBundle(path) {
  const bundle = $.NSBundle.bundleWithPath(path);
  for (const key of ["CFBundleIconFile", "CFBundleIconName"]) {
    const value = ObjC.unwrap(bundle.objectForInfoDictionaryKey(key));
    if (typeof value !== "string" || !value || value.includes("/")) continue;
    const name = value.endsWith(".icns") ? value.slice(0, -5) : value;
    const resource = ObjC.unwrap(bundle.pathForResourceOfType(name, "icns"));
    if (typeof resource === "string" && resource) return $.NSImage.alloc.initWithContentsOfFile(resource);
  }
  return null;
}

function icon(kind, path) {
  const workspace = $.NSWorkspace.sharedWorkspace;
  const genericFolder = "/System/Library/CoreServices/CoreTypes.bundle/Contents/Resources/GenericFolderIcon.icns";
  const source = $.NSScreen.screens.count > 0
    ? workspace.iconForFile(path)
    : (kind === "app" ? imageFromBundle(path) : $.NSImage.alloc.initWithContentsOfFile(genericFolder))
      ?? workspace.iconForFile(path);
  const bounds = $.NSMakeRect(0, 0, 96, 96);
  const canvas = $.NSImage.alloc.initWithSize($.NSMakeSize(96, 96));
  canvas.lockFocus;
  let bitmap;
  try {
    source.drawInRect(bounds);
    bitmap = $.NSBitmapImageRep.alloc.initWithFocusedViewRect(bounds);
  } finally {
    canvas.unlockFocus;
  }
  const png = bitmap.representationUsingTypeProperties($.NSPNGFileType, $({}));
  return ObjC.unwrap(png.base64EncodedStringWithOptions(0));
}

function run([operation, kind, path]) {
  if (operation === "display-count") return String($.NSScreen.screens.count);
  if (operation === "icon" && (kind === "app" || kind === "folder") && path) return icon(kind, path);
  throw new Error("Unsupported native operation");
}
