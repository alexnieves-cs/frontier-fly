#!/bin/sh
# PX4 SITL's own start-up script, then one module stopped. Copied into PX4's working directory and passed as `px4 -s`.
#
# PX4 1.15 has a race in its simulated timers (platforms/posix/src/px4/common/drv_hrt.cpp, hrt_call_invoke): a
# periodic timer whose module reschedules it while its callout runs goes into the timer list twice, and every timer
# behind it is lost. gyro_calibration does that at the moment of arming. When it hits, the simulated battery (or the
# barometer and compass, on PX4's own simulator) goes silent, and 5 s later PX4 reports "Battery unhealthy" and a
# failsafe on a healthy drone. PX4's main branch has since fixed it. The module only learns a gyro's bias while disarmed,
# and the simulated gyros have none.
. etc/init.d-posix/rcS
px4-gyro_calibration --instance "${px4_instance:-0}" stop || true
