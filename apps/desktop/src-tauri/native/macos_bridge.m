#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#import <Vision/Vision.h>
#import <objc/runtime.h>

// 在主线程安全执行 AppKit 调用（若当前已是主线程则同步直跑，避免死锁）
static void run_on_main_sync(dispatch_block_t block) {
    if ([NSThread isMainThread]) {
        block();
    } else {
        dispatch_sync(dispatch_get_main_queue(), block);
    }
}

static BOOL lucid_return_no(id self, SEL _cmd) {
    (void)self;
    (void)_cmd;
    return NO;
}

static BOOL lucid_return_yes_event(id self, SEL _cmd, NSEvent *event) {
    (void)self;
    (void)_cmd;
    (void)event;
    return YES;
}

// 为独立防录屏浮窗动态派生不抢焦点的 NSWindow 子类（1:1 对齐 mac_receiver.swift 的 StealthPanel 语义）
static void make_window_nonactivating(NSWindow *window) {
    if (!window) return;
    Class baseClass = object_getClass(window);
    NSString *baseName = NSStringFromClass(baseClass);
    if ([baseName hasPrefix:@"LucidStealth_"]) return;

    NSString *subName = [NSString stringWithFormat:@"LucidStealth_%@", baseName];
    Class subClass = objc_getClass(subName.UTF8String);
    if (!subClass) {
        subClass = objc_allocateClassPair(baseClass, subName.UTF8String, 0);
        if (subClass) {
            class_addMethod(subClass, @selector(canBecomeKeyWindow), (IMP)lucid_return_no, "B@:");
            class_addMethod(subClass, @selector(canBecomeMainWindow), (IMP)lucid_return_no, "B@:");
            objc_registerClassPair(subClass);
        }
    }
    if (subClass) {
        object_setClass(window, subClass);
    }

    // 尽量允许首击即穿透至内容视图（复制/切模式等按钮无需先激活窗口）
    NSView *contentView = window.contentView;
    if (contentView) {
        Class viewClass = object_getClass(contentView);
        NSString *viewName = NSStringFromClass(viewClass);
        if (![viewName hasPrefix:@"LucidFirstMouse_"]) {
            NSString *subViewName = [NSString stringWithFormat:@"LucidFirstMouse_%@", viewName];
            Class subViewClass = objc_getClass(subViewName.UTF8String);
            if (!subViewClass) {
                subViewClass = objc_allocateClassPair(viewClass, subViewName.UTF8String, 0);
                if (subViewClass) {
                    class_addMethod(subViewClass, @selector(acceptsFirstMouse:), (IMP)lucid_return_yes_event, "B@:@");
                    objc_registerClassPair(subViewClass);
                }
            }
            if (subViewClass) {
                object_setClass(contentView, subViewClass);
            }
        }
    }
}

// 向窗口底层注入原生 Apple Liquid Glass 材质视图（NSVisualEffectView）
static void ensure_visual_effect_backdrop(NSWindow *window, NSVisualEffectMaterial material, CGFloat cornerRadius) {
    if (!window || !window.contentView) return;
    NSView *contentView = window.contentView;
    NSVisualEffectView *existing = nil;
    for (NSView *sub in contentView.subviews) {
        if ([sub isKindOfClass:[NSVisualEffectView class]] && [sub.identifier isEqualToString:@"lucid_glass_bg"]) {
            existing = (NSVisualEffectView *)sub;
            break;
        }
    }
    if (!existing) {
        existing = [[NSVisualEffectView alloc] initWithFrame:contentView.bounds];
        existing.identifier = @"lucid_glass_bg";
        existing.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        existing.blendingMode = NSVisualEffectBlendingModeBehindWindow;
        existing.state = NSVisualEffectStateActive;
        existing.wantsLayer = YES;
        if (cornerRadius > 0) {
            existing.layer.cornerRadius = cornerRadius;
            existing.layer.masksToBounds = YES;
        }
        [contentView addSubview:existing positioned:NSWindowBelow relativeTo:nil];
    }
    existing.material = material;
    existing.state = NSVisualEffectStateActive;
}

static void apply_window_appearance_unlocked(NSWindow *window, int mode) {
    if (!window) return;
    if (mode == 1) {
        window.appearance = [NSAppearance appearanceNamed:NSAppearanceNameAqua];
    } else if (mode == 2) {
        window.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
    } else {
        window.appearance = nil;
    }
}

void lucid_mac_configure_main_window(void *ns_window_ptr, int appearance_mode) {
    if (!ns_window_ptr) return;
    NSWindow *window = (__bridge NSWindow *)ns_window_ptr;
    run_on_main_sync(^{
        window.opaque = NO;
        window.backgroundColor = [NSColor clearColor];
        apply_window_appearance_unlocked(window, appearance_mode);
        ensure_visual_effect_backdrop(window, NSVisualEffectMaterialSidebar, 0.0);
    });
}

void lucid_mac_configure_hud_window(void *ns_window_ptr, int protected_mode, int appearance_mode) {
    if (!ns_window_ptr) return;
    NSWindow *window = (__bridge NSWindow *)ns_window_ptr;
    run_on_main_sync(^{
        make_window_nonactivating(window);
        window.opaque = NO;
        window.backgroundColor = [NSColor clearColor];
        window.hasShadow = YES;
        window.hidesOnDeactivate = NO;
        window.movableByWindowBackground = YES;
        window.level = NSFloatingWindowLevel;
        window.collectionBehavior =
            NSWindowCollectionBehaviorCanJoinAllSpaces |
            NSWindowCollectionBehaviorFullScreenAuxiliary |
            NSWindowCollectionBehaviorStationary |
            NSWindowCollectionBehaviorIgnoresCycle;
        window.sharingType = protected_mode ? NSWindowSharingNone : NSWindowSharingReadOnly;
        apply_window_appearance_unlocked(window, appearance_mode);
        ensure_visual_effect_backdrop(window, NSVisualEffectMaterialHUDWindow, 14.0);
        if (window.contentView) {
            window.contentView.wantsLayer = YES;
            window.contentView.layer.cornerRadius = 14.0;
            window.contentView.layer.masksToBounds = YES;
        }
    });
}

void lucid_mac_set_window_appearance(void *ns_window_ptr, int appearance_mode) {
    if (!ns_window_ptr) return;
    NSWindow *window = (__bridge NSWindow *)ns_window_ptr;
    run_on_main_sync(^{
        apply_window_appearance_unlocked(window, appearance_mode);
    });
}

int lucid_mac_set_sharing_protection(void *ns_window_ptr, int protected_mode) {
    if (!ns_window_ptr) return -1;
    NSWindow *window = (__bridge NSWindow *)ns_window_ptr;
    __block int actual = -1;
    run_on_main_sync(^{
        window.sharingType = protected_mode ? NSWindowSharingNone : NSWindowSharingReadOnly;
        actual = (int)window.sharingType;
    });
    return actual;
}

int lucid_mac_get_sharing_type(void *ns_window_ptr) {
    if (!ns_window_ptr) return -1;
    NSWindow *window = (__bridge NSWindow *)ns_window_ptr;
    __block int actual = -1;
    run_on_main_sync(^{
        actual = (int)window.sharingType;
    });
    return actual;
}

void lucid_mac_show_hud_nonactivating(void *ns_window_ptr) {
    if (!ns_window_ptr) return;
    NSWindow *window = (__bridge NSWindow *)ns_window_ptr;
    run_on_main_sync(^{
        [window orderFrontRegardless];
    });
}

void lucid_mac_hide_window(void *ns_window_ptr) {
    if (!ns_window_ptr) return;
    NSWindow *window = (__bridge NSWindow *)ns_window_ptr;
    run_on_main_sync(^{
        [window orderOut:nil];
    });
}

void lucid_mac_set_window_alpha(void *ns_window_ptr, double alpha) {
    if (!ns_window_ptr) return;
    NSWindow *window = (__bridge NSWindow *)ns_window_ptr;
    run_on_main_sync(^{
        double clamped = alpha < 0.25 ? 0.25 : (alpha > 1.0 ? 1.0 : alpha);
        window.alphaValue = clamped;
    });
}

int lucid_mac_screen_capture_preflight(void) {
    return CGPreflightScreenCaptureAccess() ? 1 : 0;
}

int lucid_mac_open_screen_capture_settings(void) {
    __block BOOL opened = NO;
    run_on_main_sync(^{
        NSURL *url = [NSURL URLWithString:@"x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"];
        if (url) {
            opened = [[NSWorkspace sharedWorkspace] openURL:url];
        }
    });
    return opened ? 1 : 0;
}

int lucid_mac_accessibility_trusted(void) {
    return AXIsProcessTrusted() ? 1 : 0;
}

int lucid_mac_open_accessibility_settings(void) {
    __block BOOL opened = NO;
    run_on_main_sync(^{
        NSURL *url = [NSURL URLWithString:@"x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"];
        if (url) {
            opened = [[NSWorkspace sharedWorkspace] openURL:url];
        }
    });
    return opened ? 1 : 0;
}

// 将二进制 PNG/JPEG 交给系统原生 Vision.framework（中英高精度识别）
int lucid_mac_ocr_image_bytes(
    const uint8_t *bytes,
    size_t len,
    char **out_json,
    char **out_err
) {
    @autoreleasepool {
        if (!bytes || len == 0 || !out_json) {
            if (out_err) *out_err = strdup("输入图像字节为空");
            return 1;
        }
        NSData *data = [NSData dataWithBytes:bytes length:len];
        CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)data, NULL);
        if (!source) {
            if (out_err) *out_err = strdup("无法解码图像数据");
            return 2;
        }
        CGImageRef cgImage = CGImageSourceCreateImageAtIndex(source, 0, NULL);
        CFRelease(source);
        if (!cgImage) {
            if (out_err) *out_err = strdup("无法构建 CGImage");
            return 3;
        }

        VNRecognizeTextRequest *request = [[VNRecognizeTextRequest alloc] init];
        request.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
        request.usesLanguageCorrection = YES;
        request.recognitionLanguages = @[@"zh-Hans", @"en-US"];

        VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:cgImage options:@{}];
        NSError *error = nil;
        BOOL ok = [handler performRequests:@[request] error:&error];
        CGImageRelease(cgImage);

        if (!ok || error) {
            NSString *msg = error.localizedDescription ?: @"Vision OCR 执行失败";
            if (out_err) *out_err = strdup(msg.UTF8String);
            return 4;
        }

        NSMutableArray *lines = [NSMutableArray array];
        for (VNRecognizedTextObservation *obs in request.results) {
            VNRecognizedText *top = [[obs topCandidates:1] firstObject];
            if (!top || top.string.length == 0) continue;
            CGRect box = obs.boundingBox;
            // Vision 坐标系原点在左下角，转换为左上角归一化坐标（0..1）
            double topY = 1.0 - box.origin.y - box.size.height;
            [lines addObject:@{
                @"text": top.string,
                @"confidence": @(top.confidence),
                @"x": @(box.origin.x),
                @"y": @(topY),
                @"width": @(box.size.width),
                @"height": @(box.size.height),
            }];
        }

        // 按从上到下、从左到右排序
        [lines sortUsingComparator:^NSComparisonResult(NSDictionary *a, NSDictionary *b) {
            double ay = [a[@"y"] doubleValue];
            double by = [b[@"y"] doubleValue];
            if (fabs(ay - by) > 0.015) {
                return ay < by ? NSOrderedAscending : NSOrderedDescending;
            }
            double ax = [a[@"x"] doubleValue];
            double bx = [b[@"x"] doubleValue];
            return ax < bx ? NSOrderedAscending : NSOrderedDescending;
        }];

        NSError *jsonErr = nil;
        NSData *jsonData = [NSJSONSerialization dataWithJSONObject:lines options:0 error:&jsonErr];
        if (!jsonData || jsonErr) {
            if (out_err) *out_err = strdup("OCR 结果序列化失败");
            return 5;
        }
        NSString *jsonStr = [[NSString alloc] initWithData:jsonData encoding:NSUTF8StringEncoding];
        *out_json = strdup(jsonStr.UTF8String);
        return 0;
    }
}

// 离屏渲染一张中文考题测试 PNG，用于零权限端到端验证 Vision 原生 OCR
int lucid_mac_render_ocr_sample_png(
    const char *text_utf8,
    uint8_t **out_bytes,
    size_t *out_len
) {
    @autoreleasepool {
        if (!text_utf8 || !out_bytes || !out_len) return 1;
        NSString *text = [NSString stringWithUTF8String:text_utf8];
        if (!text) return 2;

        NSInteger width = 920;
        NSInteger height = 380;
        NSBitmapImageRep *rep = [[NSBitmapImageRep alloc]
            initWithBitmapDataPlanes:NULL
                          pixelsWide:width
                          pixelsHigh:height
                       bitsPerSample:8
                     samplesPerPixel:4
                            hasAlpha:YES
                            isPlanar:NO
                      colorSpaceName:NSCalibratedRGBColorSpace
                         bytesPerRow:0
                        bitsPerPixel:0];
        if (!rep) return 3;

        NSGraphicsContext *ctx = [NSGraphicsContext graphicsContextWithBitmapImageRep:rep];
        [NSGraphicsContext saveGraphicsState];
        [NSGraphicsContext setCurrentContext:ctx];

        [[NSColor whiteColor] setFill];
        NSRectFill(NSMakeRect(0, 0, width, height));

        NSMutableParagraphStyle *para = [[NSMutableParagraphStyle alloc] init];
        para.lineSpacing = 12.0;

        NSFont *font = [NSFont fontWithName:@"PingFang SC" size:24.0] ?: [NSFont systemFontOfSize:24.0 weight:NSFontWeightRegular];
        NSDictionary *attrs = @{
            NSFontAttributeName: font,
            NSForegroundColorAttributeName: [NSColor colorWithCalibratedWhite:0.08 alpha:1.0],
            NSParagraphStyleAttributeName: para,
        };
        [text drawInRect:NSMakeRect(40, 32, width - 80, height - 64) withAttributes:attrs];

        [NSGraphicsContext restoreGraphicsState];

        NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        if (!png || png.length == 0) return 4;

        uint8_t *buf = (uint8_t *)malloc(png.length);
        if (!buf) return 5;
        memcpy(buf, png.bytes, png.length);
        *out_bytes = buf;
        *out_len = png.length;
        return 0;
    }
}

void lucid_mac_free_ptr(void *ptr) {
    if (ptr) free(ptr);
}

// 探测 macOS 默认 HTTPS 浏览器 Bundle ID（如 com.google.Chrome / com.apple.Safari）
int lucid_mac_default_browser_bundle_id(char **out_bundle_id) {
    @autoreleasepool {
        if (!out_bundle_id) return 1;
        NSURL *httpsUrl = [NSURL URLWithString:@"https://example.com"];
        NSURL *appUrl = [[NSWorkspace sharedWorkspace] URLForApplicationToOpenURL:httpsUrl];
        if (!appUrl) return 2;
        NSBundle *bundle = [NSBundle bundleWithURL:appUrl];
        NSString *bid = bundle.bundleIdentifier;
        if (!bid || bid.length == 0) return 3;
        *out_bundle_id = strdup(bid.UTF8String);
        return 0;
    }
}
