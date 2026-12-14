// Keep a second WindowServer display alive for a headed browser test.
// CGVirtualDisplay is private to CoreGraphics. This helper is only built
// on disposable macOS CI runners, never linked into DeckWerk.
// API reference: Chromium ui/display/mac/test/virtual_display_util_mac.mm
#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>

@interface CGVirtualDisplayDescriptor : NSObject
@property(strong) NSString *name;
@property(strong) dispatch_queue_t queue;
@property unsigned int vendorID, productID, serialNum, serialNumber;
@property unsigned int maxPixelsWide, maxPixelsHigh;
@property CGSize sizeInMillimeters;
@property CGPoint redPrimary, greenPrimary, bluePrimary, whitePoint;
@end

@interface CGVirtualDisplayMode : NSObject
- (instancetype)initWithWidth:(unsigned int)width height:(unsigned int)height refreshRate:(double)hz;
@end

@interface CGVirtualDisplaySettings : NSObject
@property(strong) NSArray *modes;
@end

@interface CGVirtualDisplay : NSObject
- (instancetype)initWithDescriptor:(CGVirtualDisplayDescriptor *)descriptor;
- (BOOL)applySettings:(CGVirtualDisplaySettings *)settings;
@property(readonly) CGDirectDisplayID displayID;
@end

static CGVirtualDisplay *makeDisplay(unsigned int serial) {
  CGVirtualDisplayDescriptor *d = [NSClassFromString(@"CGVirtualDisplayDescriptor") new];
  d.name = [NSString stringWithFormat:@"DeckWerk CI %u", serial];
  d.queue = dispatch_get_main_queue();
  d.vendorID = 1234;
  d.productID = d.serialNum = d.serialNumber = serial;
  d.maxPixelsWide = 1920;
  d.maxPixelsHigh = 1080;
  d.sizeInMillimeters = CGSizeMake(480, 270);
  d.redPrimary = CGPointMake(.64, .33);
  d.greenPrimary = CGPointMake(.30, .60);
  d.bluePrimary = CGPointMake(.15, .06);
  d.whitePoint = CGPointMake(.3127, .329);
  CGVirtualDisplay *display = [[NSClassFromString(@"CGVirtualDisplay") alloc] initWithDescriptor:d];
  if (!display) return nil;
  CGVirtualDisplaySettings *settings = [NSClassFromString(@"CGVirtualDisplaySettings") new];
  settings.modes = @[[[NSClassFromString(@"CGVirtualDisplayMode") alloc]
      initWithWidth:1920 height:1080 refreshRate:60]];
  return [display applySettings:settings] ? display : nil;
}

int main(void) {
  @autoreleasepool {
    // A VM's placeholder screen may disappear when the first display connects.
    __attribute__((objc_precise_lifetime)) NSMutableArray *displays = [NSMutableArray array];
    for (unsigned int i = 1; i <= 2; i++) {
      CGVirtualDisplay *display = makeDisplay(i);
      if (!display) {
        NSLog(@"Could not create a WindowServer display");
        return 1;
      }
      [displays addObject:display];
      for (int attempt = 0; attempt < 50; attempt++) {
        [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.1]];
        CGDirectDisplayID active[4];
        uint32_t count = 0;
        if (CGGetActiveDisplayList(4, active, &count) != kCGErrorSuccess) return 1;
        if (count == 2 && CGDisplayIsActive(display.displayID)) {
          NSLog(@"Active displays: %u, %u", active[0], active[1]);
          puts("ready");
          fflush(stdout);
          // Retain both displays until the workflow terminates this helper.
          CFRunLoopRun();
          return 0;
        }
      }
    }
    NSLog(@"Expected two active displays");
    return 1;
  }
}
