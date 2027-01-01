import { createMotion } from './login/motion.js'
import { createGallery } from './login/gallery.js'
import { createAuth } from './login/auth.js'

const motion = createMotion()
motion.init()

const auth = createAuth(motion)
const gallery = createGallery(motion)

// Prioritize the sign-in panel and session state; defer ambient gallery DOM.
auth.start()
gallery.schedule()
